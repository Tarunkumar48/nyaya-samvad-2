"""Create the demo accounts (one per role) and load the SAMPLE cases into the deployed stack.

Usage:
    python scripts/seed.py --stack nyaya-samvad --region ap-south-1

You will be asked for one demo password (min 10 chars, upper + lower case + number).
All accounts get that password. Accounts: judge1, adv_menon, adv_iyer, asha, vikram, meera, registry1.
"""
import argparse
import getpass
import os
import sys
from pathlib import Path

import boto3

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import sample_loader  # noqa: E402


def outputs(cfn, stack):
    desc = cfn.describe_stacks(StackName=stack)["Stacks"][0]
    return {o["OutputKey"]: o["OutputValue"] for o in desc.get("Outputs", [])}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stack", default="nyaya-samvad")
    parser.add_argument("--region", default="ap-south-1")
    args = parser.parse_args()

    session = boto3.Session(region_name=args.region)
    out = outputs(session.client("cloudformation"), args.stack)
    password = os.environ.get("NS_DEMO_PASSWORD") or getpass.getpass("Demo password for all sample accounts: ")

    users, items = sample_loader.build_items()
    cognito = session.client("cognito-idp")
    for user in users:
        try:
            cognito.admin_create_user(UserPoolId=out["UserPoolId"], Username=user["id"], MessageAction="SUPPRESS",
                                      UserAttributes=[{"Name": "name", "Value": user["name"]}])
            print(f"created  {user['id']:<10} ({user['role']})")
        except cognito.exceptions.UsernameExistsException:
            print(f"exists   {user['id']:<10} ({user['role']})")
        cognito.admin_set_user_password(UserPoolId=out["UserPoolId"], Username=user["id"],
                                        Password=password, Permanent=True)
        cognito.admin_add_user_to_group(UserPoolId=out["UserPoolId"], Username=user["id"], GroupName=user["role"])

    table = session.resource("dynamodb").Table(out["TableName"])
    sample_loader.write_items(table, items)
    print(f"Loaded {len(items)} sample records into {out['TableName']}.")


if __name__ == "__main__":
    main()
