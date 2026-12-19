import {installed} from './rotation12.mjs';
export {args} from './rotation12.mjs';
export async function seed(ctx) {
  return installed(ctx,'single');
}
