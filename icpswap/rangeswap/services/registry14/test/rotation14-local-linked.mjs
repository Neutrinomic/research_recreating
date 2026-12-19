import {installed} from './rotation14.mjs';
export {args} from './rotation14.mjs';
export async function seed(ctx) {
  return installed(ctx,'linked');
}
