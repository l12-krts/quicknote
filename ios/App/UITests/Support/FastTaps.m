#import "FastTaps.h"

@protocol PrivatePath <NSObject>
- (instancetype)initForTouchAtPoint:(CGPoint)point offset:(double)offset;
- (void)moveToPoint:(CGPoint)point atOffset:(double)offset;
- (void)liftUpAtOffset:(double)offset;
@end

@protocol PrivateRecord <NSObject>
- (instancetype)initWithName:(NSString *)name interfaceOrientation:(NSInteger)orientation;
- (void)addPointerEventPath:(id)path;
- (BOOL)synthesizeWithError:(NSError **)error;
@end

@protocol PrivateSynthesizer <NSObject>
- (void)synthesizeEvent:(id)record completion:(void (^)(BOOL, NSError *_Nullable))completion;
@end

@protocol PrivateDevice <NSObject>
- (id<PrivateSynthesizer>)eventSynthesizer;
@end

@implementation FastTaps

+ (NSString *)play:(NSArray<NSValue *> *)touches gap:(NSTimeInterval)gap {
  Class recordClass = NSClassFromString(@"XCSynthesizedEventRecord");
  Class pathClass = NSClassFromString(@"XCPointerEventPath");
  if (!recordClass || !pathClass) return @"XCTest has no such events";

  id<PrivateRecord> record = [(id<PrivateRecord>)[recordClass alloc] initWithName:@"Fast taps" interfaceOrientation:1];
  double at = 0;
  for (NSValue *touch in touches) {
    CGRect line = touch.CGRectValue;
    CGPoint start = line.origin;
    id<PrivatePath> path = [(id<PrivatePath>)[pathClass alloc] initForTouchAtPoint:start offset:at];
    double held = 0.04;
    if (line.size.width != 0 || line.size.height != 0) {
      // A quick swipe.
      held = 0.14;
      for (int step = 1; step <= 8; step++) {
        CGPoint point = CGPointMake(start.x + line.size.width * step / 8, start.y + line.size.height * step / 8);
        [path moveToPoint:point atOffset:at + 0.02 + 0.015 * step];
      }
    }
    [path liftUpAtOffset:at + held];
    [record addPointerEventPath:path];
    at += MAX(gap, held + 0.02);
  }

  id<PrivateDevice> device = (id<PrivateDevice>)XCUIDevice.sharedDevice;
  if ([device respondsToSelector:@selector(eventSynthesizer)]) {
    __block NSString *problem = @"The taps took too long";
    XCTestExpectation *done = [[XCTestExpectation alloc] initWithDescription:@"Taps"];
    [[device eventSynthesizer] synthesizeEvent:record completion:^(BOOL worked, NSError *error) {
      problem = worked ? nil : (error.localizedDescription ?: @"The taps failed");
      [done fulfill];
    }];
    [XCTWaiter waitForExpectations:@[done] timeout:at + 20];
    return problem;
  }
  NSError *error = nil;
  if (![record respondsToSelector:@selector(synthesizeWithError:)]) return @"XCTest can't send such events";
  return [record synthesizeWithError:&error] ? nil : (error.localizedDescription ?: @"The taps failed");
}

@end
