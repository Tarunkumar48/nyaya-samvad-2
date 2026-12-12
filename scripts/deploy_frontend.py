"""Point the website at the deployed backend and publish it.

Usage:
    python scripts/deploy_frontend.py --stack nyaya-samvad --region ap-south-1

1. Writes frontend/assets/js/config.js with the API URL and Cognito IDs from the stack outputs.
2. If the stack created website hosting: uploads frontend/ to S3 and invalidates CloudFront.
   Otherwise: builds dist/nyaya-samvad-site.zip for Amplify Hosting ("Deploy without Git").
"""
import argparse
import json
import mimetypes
import shutil
import time
from pathlib import Path

import boto3

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
# Explicit types: Windows can report .js/.css as text/plain, which browsers refuse to apply.
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8",
         ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stack", default="nyaya-samvad")
    parser.add_argument("--region", default="ap-south-1")
    args = parser.parse_args()

    session = boto3.Session(region_name=args.region)
    stack = session.client("cloudformation").describe_stacks(StackName=args.stack)["Stacks"][0]
    out = {o["OutputKey"]: o["OutputValue"] for o in stack.get("Outputs", [])}

    config = {"mode": "aws", "apiUrl": out["ApiUrl"], "region": out["Region"],
              "userPoolId": out["UserPoolId"], "clientId": out["UserPoolClientId"]}
    (FRONTEND / "assets/js/config.js").write_text(
        "/* Written by scripts/deploy_frontend.py */\nwindow.NS_CONFIG = " + json.dumps(config, indent=2) + ";\n",
        encoding="utf-8")
    print("Wrote frontend/assets/js/config.js")

    bucket = out.get("WebsiteBucketName")
    if not bucket:
        archive = shutil.make_archive(str(ROOT / "dist" / "nyaya-samvad-site"), "zip", FRONTEND)
        print(f"No CloudFront hosting in this stack. Upload {archive} in AWS Amplify > Deploy without Git.")
        return

    s3 = session.client("s3")
    for path in FRONTEND.rglob("*"):
        if path.is_file():
            key = path.relative_to(FRONTEND).as_posix()
            ctype = TYPES.get(path.suffix.lower()) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            cache = "no-cache" if key.endswith((".html", "config.js")) else "max-age=300"
            s3.upload_file(str(path), bucket, key, ExtraArgs={"ContentType": ctype, "CacheControl": cache})
            print(f"uploaded {key}")
    session.client("cloudfront").create_invalidation(
        DistributionId=out["WebsiteDistributionId"],
        InvalidationBatch={"Paths": {"Quantity": 1, "Items": ["/*"]}, "CallerReference": str(time.time())})
    print(f"\nWebsite: {out['WebsiteUrl']}  (new distributions can take a few minutes to go live)")


if __name__ == "__main__":
    main()
