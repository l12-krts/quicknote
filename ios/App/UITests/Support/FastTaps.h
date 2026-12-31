#import <XCTest/XCTest.h>

NS_ASSUME_NONNULL_BEGIN

/// Touches at set times, whatever the app is doing. XCTest's own wait until
/// nothing moves any more, so they never come in the middle of a transition.
/// Uses XCTest's private events, which only tests may do.
@interface FastTaps : NSObject

/// Each touch is a line (a CGRect value: from its origin, by its size, in the
/// screen's coordinates; no size is a tap). They start `gap` seconds apart.
/// Returns when they're done, or what went wrong.
+ (nullable NSString *)play:(NSArray<NSValue *> *)touches gap:(NSTimeInterval)gap;

@end

NS_ASSUME_NONNULL_END
