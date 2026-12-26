import fs from 'node:fs';
import { MEDIA_DIR } from './global-setup';

export default async function globalTeardown() {
  fs.rmSync(MEDIA_DIR, { recursive: true, force: true });
}
