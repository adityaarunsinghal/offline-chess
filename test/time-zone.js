import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

/** The file URL of a source module, for a snippet that runs outside this process. */
export const moduleUrl = name => JSON.stringify(new URL('../src/' + name, import.meta.url).href);

/**
 * Runs the body of an async function in a child process whose local time zone is `zone`
 * and returns the value it returns. A process reads TZ once, at startup, so a Date in the
 * child really follows that zone's calendar and daylight-saving rules.
 */
export function inTimeZone(zone, body) {
  const script = 'const value = await (async () => {\n' + body + '\n})();\n'
    + 'console.log(JSON.stringify({ zone: Intl.DateTimeFormat().resolvedOptions().timeZone, value }));';
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    env: { ...process.env, TZ: zone }, encoding: 'utf8',
  });
  const result = JSON.parse(output);
  // Some runtimes report a zone under an older alias, such as Asia/Calcutta for Asia/Kolkata.
  const canonical = new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  assert.equal(result.zone, canonical, 'The child process did not switch to ' + zone + '.');
  return result.value;
}
