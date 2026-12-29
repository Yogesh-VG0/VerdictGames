// A held deployment can refresh the existing feed independently of the
// writer's head pin. This check alone never admits a catalogue mutation.
export function heldVercelFeed(env) {
  return /^[a-zA-Z0-9_-]{8,80}\.js$/.test(env.VERDICT_VERCEL_HOME_CHUNK ?? '') &&
    /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '') &&
    env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_REPOSITORY === 'Yogesh-VG0/VerdictGames' &&
    env.CATALOGUE_ROTATION_CAPACITY === 'full-v2' &&
    env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'true' &&
    env.CATALOGUE_SOURCE_MUTATION_GUARD === '1' &&
    env.CATALOGUE_PUBLISHER_ENABLED === 'false' && !env.CATALOGUE_PAIR_POLICY_ENABLED;
}

// Only the reviewed application and protected head can make a scoped
// exception for full enrichment. All other writers retain the global hold.
export function vercelRotation(env) {
  return matchesWriter(env, env.VERIFIED_ENRICHMENT_CHECKOUT);
}

export function matchesWriter(env, checked) {
  if (!heldVercelFeed(env)) return false;
  if (checked !== undefined && (env.GITHUB_ACTIONS !== 'true' ||
      env.GITHUB_WORKFLOW_REF !== 'Yogesh-VG0/VerdictGames/.github/workflows/scheduled-maintenance.yml@refs/heads/main' ||
      !/^[a-f0-9]{40}$/.test(checked))) return false;
  return env.CATALOGUE_VERCEL_ROTATION === (checked ?? env.GITHUB_SHA) + ':' + env.VERDICT_VERCEL_HOME_CHUNK;
}

export function rotationPublisher(env) {
  if (env.VERDICT_VERCEL_HOME_CHUNK || env.CATALOGUE_VERCEL_ROTATION) return vercelRotation(env);
  return env.CATALOGUE_SCOPED_PUBLICATION_HOLD === 'false' && env.CATALOGUE_PUBLISHER_ENABLED === 'true';
}

// Hand over both enrichment slots together. Keep all three current owners
// continuously active and never admit a partial or wider handoff.
const existing = ['13 1-11,13-23 * * *','17 0,12 * * *','53 2,8,14,20 * * *'];
const extended = [...existing,'47 6 * * *','47 13 * * *'];
function exactPlan(plan,expected) {
  return plan?.end===Infinity && plan.schedules.length===expected.length &&
    expected.every(cron=>plan.schedules.includes(cron));
}
export function nativeRotationPlan(plan) {
  return exactPlan(plan,existing);
}
export function externalRotationPlan(plan) {
  return exactPlan(plan,extended);
}
