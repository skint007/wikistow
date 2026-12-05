/** A view in place of the app's own part drew nothing: the runtime says so in its own words. */
export class DrewNothing extends Error {
  constructor() {
    super('it drew nothing');
    this.name = 'DrewNothing';
  }
}
