import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { HttpSource, UpdateManager } from 'velopack';

const execute = promisify(execFile);

const [installRoot, feedDir, reportPath, userDataDir, expectedCurrent, expectedTarget] =
  process.argv.slice(2);
assert(installRoot && feedDir && reportPath && userDataDir && expectedCurrent && expectedTarget);

const requests = [];
const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  const fileName = path.basename(pathname);
  const filePath = path.join(feedDir, fileName);
  requests.push(pathname);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    response.writeHead(404);
    response.end('Not found');
    return;
  }
  response.writeHead(200, {
    'Content-Type': fileName.endsWith('.json') ? 'application/json' : 'application/octet-stream',
    'Content-Length': fs.statSync(filePath).size,
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(response);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const address = server.address();
assert(address && typeof address === 'object');
const feedUrl = `http://127.0.0.1:${address.port}`;
const locator = {
  RootAppDir: installRoot,
  UpdateExePath: path.join(installRoot, 'Update.exe'),
  PackagesDir: path.join(installRoot, 'packages'),
  ManifestPath: path.join(installRoot, 'current', 'sq.version'),
  CurrentBinaryDir: path.join(installRoot, 'current'),
  IsPortable: false,
};
for (const filename of [locator.UpdateExePath, locator.ManifestPath]) {
  assert(fs.existsSync(filename), `Missing locator input: ${filename}`);
}
const manager = new UpdateManager(
  new HttpSource(feedUrl),
  {
    AllowVersionDowngrade: false,
    ExplicitChannel: 'win-x64-lite-stable',
    MaximumDeltasBeforeFallback: 10,
  },
  locator,
);

try {
  const current = manager.getCurrentVersion();
  assert.equal(current, expectedCurrent, 'Installed current version mismatch before online update');
  const update = await manager.checkForUpdatesAsync();
  assert(update, 'No online update returned');
  assert.equal(update.TargetFullRelease.Version, expectedTarget);
  assert(update.DeltasToTarget.length > 0, 'Expected a real delta update path');
  const progress = [];
  await manager.downloadUpdateAsync(update, percent => {
    if (progress.at(-1) !== percent) progress.push(percent);
  });
  for (const asset of update.DeltasToTarget) {
    assert(
      requests.includes(`/${asset.FileName}`),
      `Delta was not fetched over HTTP: ${asset.FileName}`,
    );
  }
  const pending = manager.getUpdatePendingRestart();
  assert(pending, 'No downloaded update is pending restart');
  assert.equal(pending.Version, expectedTarget);
  const pendingFile = path.isAbsolute(pending.FileName)
    ? pending.FileName
    : path.join(locator.PackagesDir, pending.FileName);
  assert(fs.existsSync(pendingFile), `Missing reconstructed full package: ${pendingFile}`);
  const reconstructedSha256 = createHash('sha256');
  for await (const chunk of fs.createReadStream(pendingFile)) reconstructedSha256.update(chunk);
  const actualSha256 = reconstructedSha256.digest('hex').toUpperCase();
  const contentComparisonPath = reportPath.replace(/\.json$/i, '-content.json');
  await execute(
    path.resolve('resources/python-win/python.exe'),
    [
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'compare-nupkg.py'),
      path.join(feedDir, update.TargetFullRelease.FileName),
      pendingFile,
      contentComparisonPath,
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const report = {
    feedUrl,
    current,
    target: update.TargetFullRelease,
    deltas: update.DeltasToTarget,
    pending,
    pendingFile,
    actualSha256,
    outerPackageSha256Matches: actualSha256 === update.TargetFullRelease.SHA256,
    contentComparisonPath,
    progress,
    requests,
  };
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  manager.waitExitThenApplyUpdate(update, false, true, [`--user-data-dir=${userDataDir}`]);
  setTimeout(() => process.exit(0), 250);
} catch (error) {
  fs.writeFileSync(
    reportPath,
    `${JSON.stringify({ feedUrl, requests, error: error.stack || String(error) }, null, 2)}\n`,
  );
  server.closeAllConnections();
  server.close();
  throw error;
}
