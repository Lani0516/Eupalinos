// Snapshot our own WKWebView. This test never reads the desktop or another app.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

static WKWebView *findWebView(NSView *view) {
    if ([view isKindOfClass:WKWebView.class]) return (WKWebView *)view;
    for (NSView *child in view.subviews) {
        WKWebView *web = findWebView(child);
        if (web) return web;
    }
    return nil;
}
void capture_workspace(const char *path) {
    NSString *target = [NSString stringWithUTF8String:path];
    for (NSWindow *window in NSApp.windows) {
        WKWebView *web = findWebView(window.contentView);
        if (!web) continue;
        WKSnapshotConfiguration *config = [WKSnapshotConfiguration new];
        config.afterScreenUpdates = YES;
        [web takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
            if (!image || error) return;
            NSBitmapImageRep *bitmap = [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
            NSData *data = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            [data writeToFile:target atomically:YES];
        }];
        return;
    }
}

bool qa_zoom_accelerator(int key) {
    NSString *ch = @[@"-", @"=", @"0"][key];
    NSEvent *event = [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:NSApp.mainWindow.windowNumber context:nil characters:ch charactersIgnoringModifiers:ch isARepeat:NO keyCode:(unsigned short[]){27,24,29}[key]];
    return [NSApp.mainMenu performKeyEquivalent:event];
}

double qa_page_zoom(void) {
    for (NSWindow *window in NSApp.windows) {
        WKWebView *web = findWebView(window.contentView);
        if (web) return web.pageZoom;
    }
    return -1;
}
