"""Exercise multipart failure, worker retry and owner download on a disposable S3 server."""

import os
import subprocess

import boto3
from botocore.config import Config
from moto.server import ThreadedMotoServer


def main():
    server = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    server.start()
    try:
        host, port = server.get_host_and_port()
        endpoint = f"http://{host}:{port}"
        s3 = boto3.client("s3", endpoint_url=endpoint, region_name="us-east-1",
                          aws_access_key_id="synthetic", aws_secret_access_key="synthetic",
                          config=Config(proxies={}))
        bucket = "export-drill"
        s3.create_bucket(Bucket=bucket)
        subprocess.run(["go", "test", "-tags", "smoke", "./internal/store", "-run",
                        "^TestMultipartFinalExport$", "-count=1", "-v"], check=True,
                       env={**os.environ, "DUCTDELTA_REQUIRE_POSTGRES": "1",
                            "DUCTDELTA_EXPORT_DRILL_URL": endpoint})
        archives = [obj for obj in s3.list_objects_v2(Bucket=bucket)["Contents"]
                    if obj["Key"].endswith(".tar.gz")]
        if len(archives) != 1 or not archives[0]["ETag"].strip('"').endswith("-2"):
            raise RuntimeError("expected one completed two-part compressed archive")
        if s3.list_multipart_uploads(Bucket=bucket).get("Uploads"):
            raise RuntimeError("failed export left an unfinished multipart upload")
        print("Verified one two-part archive and zero unfinished uploads.")
    finally:
        server.stop()


if __name__ == "__main__":
    main()
