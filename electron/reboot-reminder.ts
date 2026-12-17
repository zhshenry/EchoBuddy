import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UpdateStatus } from '../shared/desktop';

function read(path: string) {
  try { return readFileSync(path, 'utf8').trim(); }
  catch { return ''; }
}

export function rebootReminder(resources: string, userData: string) {
  const file = join(userData, 'reboot-reminder.txt');
  const id = read(join(resources, 'reboot-required.id'));
  let status: UpdateStatus['reboot'];
  if (/^\{[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\}$/i.test(id) && id === read(join(resources, 'speech-service.id'))) {
    const saved = read(file);
    if (saved !== id + ':dismissed') status = saved === id + ':card' ? 'card' : 'notice';
  } else {
    try { rmSync(file, { force: true }); } catch { /* A stale dismissal cannot match another installation. */ }
  }
  return {
    get status() { return status; },
    dismiss(target: 'notice' | 'card') {
      if (!status || (target === 'notice' && status !== 'notice')) return;
      status = target === 'notice' ? 'card' : undefined;
      try { writeFileSync(file, id + ':' + (status ?? 'dismissed'), 'utf8'); }
      catch { /* Keep the dismissal for this session even if the profile is read-only. */ }
    },
  };
}
