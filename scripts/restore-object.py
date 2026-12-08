"""Restore a synthetic manual through the release archiver and deletion worker."""

from contextlib import contextmanager
import hashlib
import multiprocessing
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import time

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from moto.server import ThreadedMotoServer


def serve_account(control):
    server = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    server.start()
    try:
        _, port = server.get_host_and_port()
        control.send(f"http://127.0.0.1:{port}")
        control.recv()
    finally:
        server.stop()
        control.close()


@contextmanager
def account(bucket):
    # Separate processes give each local S3 account independent storage.
    ctx = multiprocessing.get_context("spawn")
    control, child = ctx.Pipe()
    process = ctx.Process(target=serve_account, args=(child,))
    process.start()
    child.close()
    try:
        if not control.poll(20):
            raise RuntimeError("local object store did not start")
        endpoint = control.recv()
        settings = {"ENDPOINT": endpoint, "BUCKET": bucket, "REGION": "us-east-1",
                    "ACCESS_KEY": f"synthetic-{bucket}", "SECRET_KEY": secrets.token_hex(24)}
        s3 = boto3.client("s3", endpoint_url=endpoint, region_name=settings["REGION"],
                          aws_access_key_id=settings["ACCESS_KEY"],
                          aws_secret_access_key=settings["SECRET_KEY"], config=Config(proxies={}))
        s3.create_bucket(Bucket=bucket)
        yield s3, settings
    finally:
        if process.is_alive():
            control.send("stop")
        control.close()
        process.join(5)
        if process.is_alive():
            process.terminate()
            process.join()


def settings_env(prefix, settings):
    return {f"{prefix}_{name}": value for name, value in settings.items()}


def run_archive(binary, environment, expected, success):
    result = subprocess.run([binary, "archive-originals", "--limit", "1"],
                            env=environment, capture_output=True, text=True, timeout=30)
    if (result.returncode == 0) != success or result.stdout.strip() != f"verified={expected}":
        raise RuntimeError(f"unexpected archive result: {result.stdout.strip()} {result.stderr.strip()}")


def delete_with_worker(binary, primary, settings, key):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    environment = {**settings_env("BLOB", settings), "DATABASE_URL": os.environ["DRILL_RUNTIME_DSN"],
                   "EMAIL_PROVIDER": "log", "AUTH_CODE_SECRET": secrets.token_hex(32),
                   "METRICS_ADDR": f"127.0.0.1:{port}", "BASE_URL": "http://localhost:8080"}
    with subprocess.Popen([binary], env=environment, stdout=subprocess.DEVNULL) as worker:
        try:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and worker.poll() is None:
                try:
                    primary.head_object(Bucket=settings["BUCKET"], Key=key)
                except ClientError as err:
                    if err.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
                        return
                    raise
                time.sleep(0.1)
            raise RuntimeError("the release worker did not delete the protected primary object")
        finally:
            worker.terminate()
            try:
                worker.wait(timeout=10)
            except subprocess.TimeoutExpired:
                worker.kill()


def read_archived(archive, bucket, key, digest, size):
    copies = archive.list_objects_v2(Bucket=bucket, Prefix=f"originals/{key}/{digest}/").get("Contents", [])
    if not copies:
        raise FileNotFoundError("no archive generation matches the snapshot key and SHA-256")
    archived_key = max(item["Key"] for item in copies)
    found = archive.get_object(Bucket=bucket, Key=archived_key)
    with found["Body"] as stream:
        original = stream.read()
    if len(original) != size or hashlib.sha256(original).hexdigest() != digest or found["Metadata"].get("sha256") != digest:
        raise RuntimeError("the backup length, SHA-256 or metadata differs from the snapshot")
    return original


def recover(binaries, primary_key, snapshot_key, digest, size, content):
    with account("drill-archive") as (archive, destination):
        bucket = destination["BUCKET"]
        with account("drill-tenant") as (primary, source):
            environment = {**settings_env("ARCHIVE_SOURCE", source),
                           **settings_env("ARCHIVE_DESTINATION", destination),
                           "ARCHIVE_DATABASE_URL": os.environ["DRILL_ARCHIVE_DSN"]}
            source_obj = {"Bucket": source["BUCKET"], "Key": primary_key, "ContentType": "application/pdf"}
            primary.put_object(**source_obj, Body=content[:-1] + bytes([content[-1] ^ 1]))
            run_archive(binaries / "admin", environment, 0, False)
            if archive.list_objects_v2(Bucket=bucket).get("KeyCount") != 0:
                raise RuntimeError("a mismatched original was archived")
            primary.put_object(**source_obj, Body=content)
            run_archive(binaries / "admin", environment, 1, True)
            run_archive(binaries / "admin", environment, 0, True)
            copies = archive.list_objects_v2(Bucket=bucket).get("Contents", [])
            if len(copies) != 1:
                raise RuntimeError("an archive retry must leave exactly one copy for this request")
            try:
                archive.put_object(Bucket=bucket, Key=copies[0]["Key"], Body=b"replacement", IfNoneMatch="*")
            except ClientError as err:
                if err.response["ResponseMetadata"]["HTTPStatusCode"] != 412:
                    raise
            else:
                raise RuntimeError("conditional replacement of the archived copy succeeded")
            delete_with_worker(binaries / "worker", primary, source, primary_key)

        wrong_digest = ("1" if digest[0] == "0" else "0") + digest[1:]
        for absent_key, absent_digest in ((snapshot_key, wrong_digest), (snapshot_key + "-missing", digest)):
            try:
                read_archived(archive, bucket, absent_key, absent_digest, size)
            except FileNotFoundError:
                continue
            raise RuntimeError("the reader recovered an object for an absent snapshot key or digest")
        original = read_archived(archive, bucket, snapshot_key, digest, size)
        with account("drill-restored") as (restored, target):
            restored.put_object(Bucket=target["BUCKET"], Key=snapshot_key, Body=original, IfNoneMatch="*")
            with restored.get_object(Bucket=target["BUCKET"], Key=snapshot_key)["Body"] as stored:
                return stored.read()


if __name__ == "__main__":
    binaries, primary_key, snapshot_key, digest, size = sys.argv[1:]
    sys.stdout.buffer.write(recover(Path(binaries), primary_key, snapshot_key, digest, int(size), sys.stdin.buffer.read()))
