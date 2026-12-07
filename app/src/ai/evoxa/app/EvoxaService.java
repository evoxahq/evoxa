package ai.evoxa.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Keeps the process alive while wake-word listening is armed, including when
 * Evoxa is in the background. It does not record audio itself; it gives the
 * speech recognizer a foreground-service context so Android does not kill it.
 */
public class EvoxaService extends Service {

    private static final String CHANNEL = "evoxa_wake";
    private static final int NOTIFICATION_ID = 0xE0A1;

    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Evoxa wake word",
                    NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Keeps wake-word listening alive in the background");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "stop".equals(intent.getAction())) {
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 7, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Evoxa is listening")
                .setContentText("Say “Evoxa” to give a command")
                .setContentIntent(pi)
                .setOngoing(true)
                .setShowWhen(false);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, b.build(),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            } else {
                startForeground(NOTIFICATION_ID, b.build());
            }
        } catch (Exception ignored) { }
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
