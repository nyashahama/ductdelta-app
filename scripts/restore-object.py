"""Exercise immutable backup and whole-object recovery using two disposable Moto buckets."""

import hashlib
import sys

import boto3
from botocore.exceptions import ClientError
from moto.server import ThreadedMotoServer


def recover(content):
    server = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    server.start()
    try:
        host, port = server.get_host_and_port()
        s3 = boto3.client("s3", endpoint_url=f"http://{host}:{port}", region_name="us-east-1",
                          aws_access_key_id="synthetic", aws_secret_access_key="synthetic")
        primary, backup = "drill-tenant-data", "drill-locked-backup"
        for bucket in (primary, backup):
            s3.create_bucket(Bucket=bucket)
        key = "synthetic/manual.pdf"
        checksum = hashlib.sha256(content).hexdigest()
        backup_key = f"snapshots/synthetic/{checksum}"
        s3.put_object(Bucket=primary, Key=key, Body=content)
        with s3.get_object(Bucket=primary, Key=key)["Body"] as src:
            s3.put_object(Bucket=backup, Key=backup_key, Body=src.read(), IfNoneMatch="*")
        try:
            s3.put_object(Bucket=backup, Key=backup_key, Body=b"replacement", IfNoneMatch="*")
        except ClientError as err:
            if err.response["ResponseMetadata"]["HTTPStatusCode"] != 412:
                raise
        else:
            raise RuntimeError("backup accepted a conditional replacement")

        s3.delete_object(Bucket=primary, Key=key)
        try:
            s3.head_object(Bucket=primary, Key=key)
        except ClientError as err:
            if err.response["ResponseMetadata"]["HTTPStatusCode"] != 404:
                raise
        else:
            raise RuntimeError("primary object still present")

        with s3.get_object(Bucket=backup, Key=backup_key)["Body"] as src:
            s3.put_object(Bucket=primary, Key=key, Body=src.read(), IfNoneMatch="*")
        with s3.get_object(Bucket=primary, Key=key)["Body"] as restored:
            return restored.read()
    finally:
        server.stop()


if __name__ == "__main__":
    sys.stdout.buffer.write(recover(sys.stdin.buffer.read()))
