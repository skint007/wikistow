#import <Foundation/Foundation.h>
#import <ReactCommon/RCTTurboModule.h>

/**
 * Hands React Native the C++ module in `cpp/WikistowSodium.h`. It is named in
 * `package.json` under `codegenConfig.ios.modulesProvider`, which is how the
 * app finds it. Android needs no such class: see `react-native.config.js`.
 */
@interface WikistowSodiumProvider : NSObject <RCTModuleProvider>
@end
