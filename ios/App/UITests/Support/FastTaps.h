#import <XCTest/XCTest.h>

NS_ASSUME_NONNULL_BEGIN

/// Taps at set times, whatever the app is doing. XCTest's own taps wait until
/// nothing moves any more, so they never come in the middle of a transition.
/// Uses XCTest's private events, which only tests may do.
@interface FastTaps : NSObject

/// `points` (CGPoint values, in the screen's coordinates), `gap` seconds apart.
/// Returns when they're done, or what went wrong.
+ (nullable NSString *)tap:(NSArray<NSValue *> *)points gap:(NSTimeInterval)gap;

@end

NS_ASSUME_NONNULL_END
