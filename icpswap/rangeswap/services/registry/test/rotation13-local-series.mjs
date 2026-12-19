import {installed} from './rotation13.mjs';
export {args} from './rotation13.mjs';
export async function seed(ctx) {
  return installed(ctx,'series');
}
