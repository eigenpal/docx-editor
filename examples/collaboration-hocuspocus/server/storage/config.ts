type Storage =
  | { kind: 'files' }
  | { kind: 'sqlite'; filename: string }
  | { kind: 'postgres'; url: string }
  | { kind: 's3'; bucket: string; endpoint?: string };

// Never start with empty files because production configuration is incomplete.
export function storageConfig(env: NodeJS.ProcessEnv): Storage {
  const {
    COLLAB_SQLITE_PATH: filename,
    COLLAB_POSTGRES_URL: url,
    COLLAB_S3_BUCKET: bucket,
    COLLAB_S3_ENDPOINT: endpoint,
  } = env;
  const settings = [filename, url, bucket].filter((v) => v !== undefined);
  if (settings.length > 1 || settings.some((value) => !value.trim()))
    throw new Error(
      'Set only one of COLLAB_SQLITE_PATH, COLLAB_POSTGRES_URL, or COLLAB_S3_BUCKET to a nonempty value.'
    );
  if ((env.COLLAB_PREVIOUS_SERVER || env.COLLAB_RECOVER_FORMAT) && !filename)
    throw new Error('Participant recovery requires COLLAB_SQLITE_PATH.');
  // The local emulator always gets synthetic credentials. Use the normal AWS chain only
  // with an explicit bucket, a region, and no custom endpoint.
  if (
    endpoint !== undefined &&
    (!bucket ||
      !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(endpoint) ||
      Number(endpoint.split(':').at(-1)) > 65535)
  )
    throw new Error('For Moto, set COLLAB_S3_BUCKET and COLLAB_S3_ENDPOINT=http://127.0.0.1:5055.');
  if (bucket) {
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
      throw new Error('Use an S3 bucket name with 3 to 63 lowercase letters, digits, or hyphens.');
    if (!endpoint && !env.AWS_REGION?.trim())
      throw new Error('Set AWS_REGION for S3, or COLLAB_S3_ENDPOINT for Moto.');
    return { kind: 's3', bucket, endpoint };
  }
  if (url) {
    if (!/^postgres(ql)?:\/\//.test(url) || !URL.canParse(url) || !new URL(url).hostname)
      throw new Error('Set COLLAB_POSTGRES_URL to a PostgreSQL connection URL with a host.');
    return { kind: 'postgres', url };
  }
  return filename ? { kind: 'sqlite', filename } : { kind: 'files' };
}
