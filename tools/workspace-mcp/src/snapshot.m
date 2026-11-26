#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <WebKit/WebKit.h>
#include <unistd.h>

// The MCP process supplies the process group of its own still-waitable child.
int workspace_window(int group, uint32_t *windowID) {
    @autoreleasepool {
        if (!CGPreflightScreenCaptureAccess()) return -1;
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        for (NSDictionary *window in windows) {
            pid_t owner = [window[(id)kCGWindowOwnerPID] intValue];
            if (owner > 0 && getpgid(owner) == group &&
                [window[(id)kCGWindowLayer] intValue] == 0 &&
                [window[(id)kCGWindowAlpha] doubleValue] > 0) {
                *windowID = [window[(id)kCGWindowNumber] unsignedIntValue];
                return 0;
            }
        }
        return 1;
    }
}

@interface Preview : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) NSURL *url;
@property (nonatomic, strong) NSURL *output;
@property (nonatomic, strong) NSDate *readyDeadline;
@property (nonatomic) unsigned delay;
@property (nonatomic) BOOL done;
@property (nonatomic, copy) NSString *error;
@end

@implementation Preview
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
 decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    BOOL sameOrigin = [url.scheme isEqualToString:@"http"] &&
        [url.host isEqualToString:@"127.0.0.1"] &&
        [(url.port ?: @80) isEqual:(self.url.port ?: @80)] && !url.user && !url.password;
    decide(sameOrigin ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    if (!sameOrigin && action.targetFrame.isMainFrame) {
        self.error = @"Preview navigation left the workspace origin";
    }
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
 decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    NSHTTPURLResponse *http = (NSHTTPURLResponse *)response.response;
    if (response.isForMainFrame && [http isKindOfClass:NSHTTPURLResponse.class] && http.statusCode >= 400) {
        self.error = [NSString stringWithFormat:@"Preview returned HTTP %ld", (long)http.statusCode];
        decide(WKNavigationResponsePolicyCancel);
        return;
    }
    decide(WKNavigationResponsePolicyAllow);
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (!self.error && [error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCannotConnectToHost) {
        if (self.readyDeadline.timeIntervalSinceNow > 0) {
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 180 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
                [web loadRequest:[NSURLRequest requestWithURL:self.url]];
            });
        } else {
            self.error = @"The workspace preview did not accept a connection within 6 seconds. Check the Run action output and its port.";
        }
        return;
    }
    if (!self.error) self.error = error.localizedDescription;
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (!self.error) self.error = error.localizedDescription;
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    self.error = @"The preview WebKit process exited";
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, self.delay * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        WKSnapshotConfiguration *config = [WKSnapshotConfiguration new];
        config.afterScreenUpdates = YES;
        [web takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
            if (!image) { self.error = error.localizedDescription ?: @"Empty WebKit snapshot"; return; }
            NSSize size = web.bounds.size;
            NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
                pixelsWide:(NSInteger)size.width pixelsHigh:(NSInteger)size.height bitsPerSample:8
                samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace
                bytesPerRow:0 bitsPerPixel:0];
            [NSGraphicsContext saveGraphicsState];
            NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
            [image drawInRect:NSMakeRect(0, 0, size.width, size.height)];
            [NSGraphicsContext restoreGraphicsState];
            NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            NSError *writeError = nil;
            if (![png writeToURL:self.output options:NSDataWritingAtomic error:&writeError]) {
                self.error = writeError.localizedDescription ?: @"Could not encode preview PNG";
                return;
            }
            self.done = YES;
        }];
    });
}
@end

// Runs on the main thread of a short-lived helper, separate from the desktop app and MCP stdio.
int workspace_preview(const char *urlString, const char *output, unsigned width,
                      unsigned height, unsigned delay) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp finishLaunching];
        Preview *preview = [Preview new];
        preview.url = [NSURL URLWithString:[NSString stringWithUTF8String:urlString]];
        preview.output = [NSURL fileURLWithFileSystemRepresentation:output isDirectory:NO relativeToURL:nil];
        preview.delay = delay;
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        NSRect frame = NSMakeRect(0, 0, width, height);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless
            backing:NSBackingStoreBuffered defer:NO];
        WKWebView *web = [[WKWebView alloc] initWithFrame:frame configuration:config];
        web.navigationDelegate = preview;
        window.contentView = web;
        [window setFrameOrigin:NSMakePoint(-16000, -16000)];
        [window orderBack:nil];

        // Isolate scripts, styles and other subresources as well as main-frame redirects.
        NSString *origin = [NSString stringWithFormat:@"^http://127[.]0[.]0[.]1%@/",
            preview.url.port && ![preview.url.port isEqual:@80] ?
            [@":" stringByAppendingString:preview.url.port.stringValue] : @""];
        NSArray *rules = @[
            @{@"trigger": @{@"url-filter": @".*"}, @"action": @{@"type": @"block"}},
            @{@"trigger": @{@"url-filter": origin}, @"action": @{@"type": @"ignore-previous-rules"}},
            @{@"trigger": @{@"url-filter": @"^data:"}, @"action": @{@"type": @"ignore-previous-rules"}},
            @{@"trigger": @{@"url-filter": @"^blob:"}, @"action": @{@"type": @"ignore-previous-rules"}}
        ];
        NSData *data = [NSJSONSerialization dataWithJSONObject:rules options:0 error:nil];
        NSString *source = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        WKContentRuleListStore *store = [WKContentRuleListStore storeWithURL:preview.output.URLByDeletingLastPathComponent];
        [store compileContentRuleListForIdentifier:@"workspace-origin" encodedContentRuleList:source
            completionHandler:^(WKContentRuleList *list, NSError *error) {
                if (!list) { preview.error = error.localizedDescription ?: @"Cannot isolate preview"; return; }
                [web.configuration.userContentController addContentRuleList:list];
                preview.readyDeadline = [NSDate dateWithTimeIntervalSinceNow:6];
                [web loadRequest:[NSURLRequest requestWithURL:preview.url]];
            }];
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:12 + delay / 1000.0];
        while (!preview.done && !preview.error && deadline.timeIntervalSinceNow > 0) {
            @autoreleasepool {
                [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.03]];
            }
        }
        [window orderOut:nil];
        if (!preview.done) {
            fprintf(stderr, "%s\n", (preview.error ?: @"Timed out loading the workspace preview").UTF8String);
            return 1;
        }
        return 0;
    }
}
