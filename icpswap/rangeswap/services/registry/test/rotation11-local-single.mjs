import {installed} from './rotation11.mjs';
export {args} from './rotation11.mjs';
export async function seed(ctx) {
  return installed(ctx,'single');
}
