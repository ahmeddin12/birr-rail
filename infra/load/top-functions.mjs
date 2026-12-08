// Where a CPU profile's time went: by package, and the busiest functions.
//   node infra/load/top-functions.mjs infra/load/results/<label>-api.cpuprofile
import { readFileSync } from 'node:fs';

const profile = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const byId = new Map(profile.nodes.map((node) => [node.id, node]));
// Each sample names the function running at that moment; the time to the next sample is its.
const selfMs = new Map();
profile.samples.forEach((id, index) => {
  selfMs.set(id, (selfMs.get(id) ?? 0) + (profile.timeDeltas[index + 1] ?? 0) / 1_000);
});

const where = (url) => {
  if (url === '') return '(native / idle)';
  const pkg =
    /node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(
      url,
    );
  if (pkg !== null) return pkg[1].replace('\\', '/');
  if (url.startsWith('node:')) return 'node core';
  return url.includes('apps') ? 'birr-rail code' : url;
};

const byPackage = new Map();
const byFunction = new Map();
let total = 0;
for (const [id, ms] of selfMs) {
  const { callFrame } = byId.get(id);
  total += ms;
  const pkg = callFrame.functionName === '(idle)' ? '(idle)' : where(callFrame.url);
  byPackage.set(pkg, (byPackage.get(pkg) ?? 0) + ms);
  const name = `${callFrame.functionName || '(anonymous)'}  ${where(callFrame.url)}`;
  byFunction.set(name, (byFunction.get(name) ?? 0) + ms);
}

const top = (map, n) =>
  [...map]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, ms]) => `${((ms / total) * 100).toFixed(1).padStart(5)}%  ${name}`);
console.log(
  `Profile: ${(total / 1_000).toFixed(1)} s\n\nBy package:\n${top(byPackage, 15).join('\n')}`,
);
console.log(`\nBusiest functions:\n${top(byFunction, 20).join('\n')}`);
