import {prepare} from './rotation13.mjs';
export {args,verify} from './rotation13.mjs';
export async function seed(ctx) {
  return prepare(ctx,'single',true);
}
