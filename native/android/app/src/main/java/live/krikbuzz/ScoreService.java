package live.krikbuzz;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import org.json.JSONObject;
import java.io.IOException;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

public final class ScoreService extends Service {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final OkHttpClient client = new OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS).build();
    private SharedPreferences preferences;
    private WindowManager manager;
    private WindowManager.LayoutParams params;
    private LinearLayout panel, detail;
    private TextView headline, figures;
    private WebSocket socket;
    private Call request;
    private JSONObject score, real;
    private String matchId = "featured";
    private int seq, epoch;
    private boolean expanded, live, dragging, active;
    private float startX, startY;
    private int offsetX, offsetY;
    private String url, configuredUrl, last = "";
    private final Runnable reconnect = () -> connect();

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if ((intent != null && "stop".equals(intent.getAction())) || !Settings.canDrawOverlays(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        preferences = getSharedPreferences("score", MODE_PRIVATE);
        String nextUrl = preferences.getString("server", "");
        if (active && nextUrl.equals(configuredUrl)) return START_NOT_STICKY;
        configuredUrl = nextUrl;
        Uri parsed = Uri.parse(nextUrl);
        String tracking = parsed.getQueryParameter("match");
        if ("demo".equals(tracking) || "/demo".equals(parsed.getPath())) matchId = "demo";
        else matchId = tracking != null && tracking.matches("espn-[0-9]+-[0-9]+") ? tracking : "featured";
        url = parsed.buildUpon().path("").clearQuery().fragment(null).build().toString();
        NotificationManager notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel("score", "Floating score", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, ScoreService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent launch = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        startForeground(1, new Notification.Builder(this, "score").setContentTitle("Krikbuzz score is pinned")
            .setSmallIcon(android.R.drawable.ic_menu_compass).setOngoing(true).setContentIntent(launch)
            .addAction(new Notification.Action.Builder(null, "Unpin", stop).build()).build());
        if (panel == null) {
            try { attach(); }
            catch (SecurityException | WindowManager.BadTokenException error) { stopSelf(); return START_NOT_STICKY; }
        }
        active = true;
        seq = 0;
        score = null;
        real = null;
        connect();
        return START_NOT_STICKY;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private void attach() {
        manager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(12), dp(5), dp(12), dp(5));
        headline = new TextView(this);
        headline.setMinHeight(dp(40));
        headline.setGravity(Gravity.CENTER_VERTICAL);
        headline.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        headline.setTextColor(Color.parseColor("#cafa72"));
        headline.setOnClickListener(v -> { expanded = !expanded; draw(); });
        headline.setOnTouchListener((v, event) -> move(event));
        panel.addView(headline);
        detail = new LinearLayout(this);
        detail.setOrientation(LinearLayout.VERTICAL);
        figures = new TextView(this);
        figures.setTextColor(Color.WHITE);
        detail.addView(figures);
        TextView opacityLabel = new TextView(this);
        opacityLabel.setText("Background opacity");
        opacityLabel.setTextColor(Color.WHITE);
        detail.addView(opacityLabel);
        SeekBar opacity = new SeekBar(this);
        opacity.setMax(45);
        opacity.setProgress(preferences.getInt("opacity", 40));
        opacity.setContentDescription("Background opacity");
        opacity.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            public void onProgressChanged(SeekBar bar, int value, boolean fromUser) {
                if (fromUser) { preferences.edit().putInt("opacity", value).apply(); background(); }
            }
            public void onStartTrackingTouch(SeekBar bar) {}
            public void onStopTrackingTouch(SeekBar bar) {}
        });
        detail.addView(opacity);
        Button theme = new Button(this);
        theme.setText("Change appearance");
        theme.setOnClickListener(v -> {
            preferences.edit().putInt("theme", (preferences.getInt("theme", 0) + 1) % 3).apply();
            background();
        });
        detail.addView(theme);
        Button stop = new Button(this);
        stop.setText("Unpin");
        stop.setOnClickListener(v -> stopSelf());
        detail.addView(stop);
        panel.addView(detail);
        params = new WindowManager.LayoutParams(dp(244), -2, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL, PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.LEFT;
        params.x = preferences.getInt("x", dp(14));
        params.y = preferences.getInt("y", dp(64));
        manager.addView(panel, params);
        draw();
    }

    private boolean move(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                startX = event.getRawX(); startY = event.getRawY();
                offsetX = params.x; offsetY = params.y;
                dragging = false;
                return false;
            case MotionEvent.ACTION_MOVE:
                float dx = event.getRawX() - startX, dy = event.getRawY() - startY;
                if (dragging || Math.hypot(dx, dy) > dp(7)) {
                    dragging = true;
                    params.x = offsetX + (int) dx;
                    params.y = offsetY + (int) dy;
                    clamp();
                    manager.updateViewLayout(panel, params);
                    return true;
                }
                return false;
            case MotionEvent.ACTION_UP:
                if (!dragging) return false;
                int width = getResources().getDisplayMetrics().widthPixels;
                params.x = params.x + params.width / 2 < width / 2 ? dp(8) : width - params.width - dp(8);
                clamp();
                manager.updateViewLayout(panel, params);
                preferences.edit().putInt("x", params.x).putInt("y", params.y).apply();
                return true;
            default: return false;
        }
    }

    private void clamp() {
        params.x = Math.max(0, Math.min(params.x, getResources().getDisplayMetrics().widthPixels - params.width));
        params.y = Math.max(0, Math.min(params.y, getResources().getDisplayMetrics().heightPixels - (expanded ? dp(250) : dp(95))));
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        if (panel != null) draw();
    }

    private void background() {
        int theme = preferences.getInt("theme", 0);
        int rgb = theme == 0 ? 0x192119 : theme == 1 ? 0x405644 : 0;
        GradientDrawable color = new GradientDrawable();
        color.setColor(((preferences.getInt("opacity", 40) + 55) * 255 / 100 << 24) | rgb);
        color.setCornerRadius(dp(12));
        color.setStroke(dp(1), Color.parseColor("#627b54"));
        panel.setBackground(color);
    }

    private void draw() {
        if (panel == null) return;
        headline.setText(score == null ? "Connecting…" : score.optString("team") + " " + score.optInt("runs") + "/" + score.optInt("wickets") +
            " · " + score.optString("overs") + " ov " + (live ? "•" : "◌"));
        if (real != null) {
            renderReal();
        } else if (score != null) {
            String chase = score.isNull("needed") ? "" : " · Need " + score.optInt("needed") + " from " + score.optInt("ballsLeft");
            var activeBatters = score.optJSONArray("active");
            String batters = activeBatters != null ? activeBatters.optString(0) + " · " + activeBatters.optString(1) : "";
            figures.setText("RR " + (score.isNull("runRate") ? "–" : score.optString("runRate")) + chase + "\n" + batters + "\n" + last);
        }
        detail.setVisibility(expanded ? android.view.View.VISIBLE : android.view.View.GONE);
        params.width = Math.min(dp(expanded ? 325 : 244), getResources().getDisplayMetrics().widthPixels);
        clamp();
        manager.updateViewLayout(panel, params);
        background();
    }

    private void connect() {
        if (!active) return;
        int connection = ++epoch;
        main.removeCallbacks(reconnect);
        if ("demo".equals(matchId)) { live = false; draw(); }
        if (socket != null) socket.cancel();
        if (request != null) request.cancel();
        if (!"demo".equals(matchId)) {
            fetchReal(connection);
            return;
        }
        if (seq != 0) { stream(connection); return; }
        request = client.newCall(new Request.Builder().url(url + "/api/matches/demo/snapshot").build());
        request.enqueue(new Callback() {
            public void onFailure(Call call, IOException error) { retry(connection); }
            public void onResponse(Call call, Response response) {
                try (response) {
                    if (!response.isSuccessful() || response.body() == null) { retry(connection); return; }
                    JSONObject snapshot = new JSONObject(response.body().string());
                    main.post(() -> {
                        if (!active || epoch != connection) return;
                        score = snapshot.optJSONObject("score"); seq = snapshot.optInt("seq");
                        draw(); stream(connection);
                    });
                } catch (Exception error) { retry(connection); }
            }
        });
    }

    private void renderReal() {
        var teams = real.optJSONArray("teams");
        if (teams == null) return;
        String summary = "";
        String firstValid = "";
        String batting = "";
        for (int i = 0; i < teams.length(); i++) {
            JSONObject team = teams.optJSONObject(i);
            if (team == null) continue;
            String points = team.optString("score");
            String compact = team.optString("code") + (points.isEmpty() ? "" : " " + points.split(" \\(", 2)[0]);
            if (firstValid.isEmpty() || (!points.isEmpty() && !firstValid.contains(" "))) firstValid = compact;
            if (team.optString("id").equals(real.optString("battingTeamId")) && !points.isEmpty()) batting = compact;
            summary += team.optString("name") + " " + points + "\n";
        }
        headline.setText((batting.isEmpty() ? firstValid : batting) + (live && "live".equals(real.optString("state")) ? " •" : live ? "" : " ◌"));
        figures.setText(summary + real.optString("detail"));
    }

    private void fetchReal(int connection) {
        request = client.newCall(new Request.Builder().url(url + "/api/cricket/" + matchId).build());
        request.enqueue(new Callback() {
            public void onFailure(Call call, IOException error) { retry(connection); }
            public void onResponse(Call call, Response response) {
                try (response) {
                    if (!response.isSuccessful() || response.body() == null) { retry(connection); return; }
                    JSONObject data = new JSONObject(response.body().string());
                    main.post(() -> {
                        if (!active || epoch != connection) return;
                        real = data.optJSONObject("match");
                        live = !data.optBoolean("stale");
                        draw();
                        main.postDelayed(reconnect, 20000);
                    });
                } catch (Exception error) { retry(connection); }
            }
        });
    }

    private void stream(int connection) {
        socket = client.newWebSocket(new Request.Builder().url(url.replaceFirst("^https:", "wss:") + "/ws?matchId=demo&since=" + seq).build(), new WebSocketListener() {
            @Override public void onMessage(WebSocket webSocket, String text) {
                main.post(() -> {
                    if (!active || epoch != connection) return;
                    try {
                        JSONObject event = new JSONObject(text);
                        String kind = event.optString("type");
                        int latest = event.optInt("seq");
                        if ("ball".equals(kind) && latest > seq) {
                            if (latest != seq + 1) { retry(connection); return; }
                            seq = latest; score = event.optJSONObject("nextScore");
                            last = event.optString("event") + " · " + event.optString("batter");
                        } else if ("ready".equals(kind)) {
                            if (latest < seq) { seq = 0; retry(connection); return; }
                            live = true;
                        }
                        draw();
                    } catch (Exception error) { retry(connection); }
                });
            }
            @Override public void onFailure(WebSocket ws, Throwable error, Response response) { retry(connection); }
            @Override public void onClosed(WebSocket ws, int code, String reason) { retry(connection); }
        });
    }

    private void retry(int connection) {
        main.post(() -> {
            if (!active || epoch != connection) return;
            live = false;
            draw();
            main.removeCallbacks(reconnect);
            main.postDelayed(reconnect, "demo".equals(matchId) ? 1600 : 8000);
        });
    }

    @Override public void onDestroy() {
        active = false;
        main.removeCallbacksAndMessages(null);
        if (socket != null) socket.cancel();
        if (request != null) request.cancel();
        if (panel != null) manager.removeView(panel);
        panel = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
