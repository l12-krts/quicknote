#import "FastTaps.h"

@protocol PrivatePath <NSObject>
- (instancetype)initForTouchAtPoint:(CGPoint)point offset:(double)offset;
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

+ (NSString *)tap:(NSArray<NSValue *> *)points gap:(NSTimeInterval)gap {
  Class recordClass = NSClassFromString(@"XCSynthesizedEventRecord");
  Class pathClass = NSClassFromString(@"XCPointerEventPath");
  if (!recordClass || !pathClass) return @"XCTest has no such events";

  id<PrivateRecord> record = [(id<PrivateRecord>)[recordClass alloc] initWithName:@"Fast taps" interfaceOrientation:1];
  double at = 0;
  for (NSValue *point in points) {
    id<PrivatePath> path = [(id<PrivatePath>)[pathClass alloc] initForTouchAtPoint:point.CGPointValue offset:at];
    [path liftUpAtOffset:at + 0.04];
    [record addPointerEventPath:path];
    at += gap;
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
