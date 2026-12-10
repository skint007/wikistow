#import "WikistowSodiumProvider.h"

#import <ReactCommon/CallInvoker.h>
#import <ReactCommon/TurboModule.h>

#import "WikistowSodium.h"

@implementation WikistowSodiumProvider

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::WikistowSodium>(params.jsInvoker);
}

@end
