import assert from 'node:assert/strict';

export async function open(command) {
  const call = (...args) =>
    command(
      'python',
      '-c',
      `
import boto3, sys
from botocore.exceptions import ClientError
s3 = boto3.client('s3', endpoint_url='http://127.0.0.1:5000', region_name='us-east-1',
    aws_access_key_id='test', aws_secret_access_key='test')
bucket = 'room-probe'
op, *args = sys.argv[1:]
if op == 'init':
    s3.create_bucket(Bucket=bucket)
elif op == 'get':
    try:
        result = s3.get_object(Bucket=bucket, Key=args[0])
        print(result['Body'].read().decode(), result['ETag'])
    except s3.exceptions.NoSuchKey:
        print('missing')
else:
    key, etag, body = args
    condition = {'IfMatch': etag} if etag else {'IfNoneMatch': '*'}
    try:
        s3.put_object(Bucket=bucket, Key=key, Body=body.encode(), **condition)
        print('1')
    except ClientError as error:
        if error.response['ResponseMetadata']['HTTPStatusCode'] != 412:
            raise
        print('0')
`,
      ...args
    );
  await call('init');
  return {
    async read(id) {
      const result = await call('get', id);
      if (result === 'missing') return null;
      const [value, token] = result.split(' ');
      assert.ok(value && token);
      return { value, token };
    },
    write(id, before, after) {
      return call('put', id, before ?? '', after);
    },
  };
}
