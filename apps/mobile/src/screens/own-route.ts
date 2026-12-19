import {
  StackActions,
  type NavigationProp,
  type ParamListBase,
  type Route,
} from '@react-navigation/native';

/**
 * Put `name` in the place of the screen whose route is `own`, wherever it
 * is in its stack. A plain `navigation.replace` acts on the route on top,
 * which is another screen when this one learns something while behind it,
 * as a page learning it moved while Search's page shows in front (#1365).
 * A route no longer in the stack is left as it is.
 */
export function replaceOwn<Params extends ParamListBase, Name extends keyof Params & string>(
  navigation: NavigationProp<Params>,
  own: Pick<Route<string>, 'key'>,
  name: Name,
  params: Params[Name],
): void {
  navigation.dispatch({
    ...StackActions.replace(name, params as object | undefined),
    source: own.key,
    target: navigation.getState().key,
  });
}
