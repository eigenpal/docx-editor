import { CreateBucketCommand } from '@aws-sdk/client-s3';
import { storageConfig } from '../config.ts';
import { s3Client } from './index.ts';

const config = storageConfig(process.env);
if (config.kind !== 's3' || !config.endpoint)
  throw new Error('Set COLLAB_S3_BUCKET and COLLAB_S3_ENDPOINT for local Moto.');
const client = s3Client(config.endpoint);
try {
  await client.send(new CreateBucketCommand({ Bucket: config.bucket }));
  console.log('Created the local Moto bucket.');
} finally {
  client.destroy();
}
