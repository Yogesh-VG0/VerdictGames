// Bind the Vercel writer to one reviewed application and protected head.
// A new deployment, pending legacy publication or missing guard closes it.
export function vercelRotation(env) {
  return /^[a-zA-Z0-9_-]{8,80}\.js$/.test(env.VERDICT_VERCEL_HOME_CHUNK ?? '') &&
    /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') &&
    env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_REPOSITORY === 'Yogesh-VG0/VerdictGames' &&
    env.CATALOGUE_VERCEL_ROTATION === env.GITHUB_SHA + ':' + env.VERDICT_VERCEL_HOME_CHUNK &&
    env.CATALOGUE_ROTATION_CAPACITY === 'full-v2' &&
    env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'false' &&
    env.CATALOGUE_SOURCE_MUTATION_GUARD === '1' &&
    env.CATALOGUE_PUBLISHER_ENABLED === 'false' && !env.CATALOGUE_PAIR_POLICY_ENABLED;
}

export function rotationPublisher(env) {
  if (env.VERDICT_VERCEL_HOME_CHUNK || env.CATALOGUE_VERCEL_ROTATION) return vercelRotation(env);
  return env.CATALOGUE_PUBLISHER_ENABLED === 'true';
}
