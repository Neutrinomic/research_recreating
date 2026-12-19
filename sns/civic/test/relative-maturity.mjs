// Run the child reward journey with concurrent relative relock requests.
import {lockScenario} from './timestamp.mjs';
export {args} from './timestamp.mjs';
export async function seed(ctx) {
  return lockScenario(ctx,true);
}
