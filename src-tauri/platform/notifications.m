#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>

int requestAgentNotifications(void) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block BOOL authorized = NO;
    [[UNUserNotificationCenter currentNotificationCenter] requestAuthorizationWithOptions:UNAuthorizationOptionAlert completionHandler:^(BOOL granted, NSError *error) {
        authorized = granted && !error;
        dispatch_semaphore_signal(done);
    }];
    return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_SEC)) == 0 && authorized;
}
void postAgentNotification(const char *message) {
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = @"Conductor Pro";
    content.body = [NSString stringWithUTF8String:message];
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString content:content trigger:nil];
    [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:request withCompletionHandler:nil];
}
