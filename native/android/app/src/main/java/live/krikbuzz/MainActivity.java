package live.krikbuzz;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class MainActivity extends Activity {
    static final String DEFAULT_SERVER = "https://krikbuzz-live-9pm2.onrender.com";
    private EditText server;
    private boolean requested;
    private boolean fromWebsite;
    private String pendingPin;

    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(48, 88, 48, 32);
        layout.setBackgroundColor(Color.rgb(17, 22, 17));
        TextView title = new TextView(this);
        title.setText("Krikbuzz Live");
        title.setTextSize(28);
        title.setTextColor(Color.parseColor("#cafa72"));
        layout.addView(title);
        server = new EditText(this);
        server.setHint("https://your-match-server");
        server.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        server.setSingleLine();
        server.setText(getSharedPreferences("score", MODE_PRIVATE).getString("server", DEFAULT_SERVER));
        layout.addView(server);
        Button pin = new Button(this);
        pin.setText("Pin over apps");
        pin.setOnClickListener(v -> requestPin());
        layout.addView(pin);
        Button stop = new Button(this);
        stop.setText("Unpin score");
        stop.setOnClickListener(v -> stopService(new Intent(this, ScoreService.class)));
        layout.addView(stop);
        setContentView(layout);
        if (bundle != null) {
            requested = bundle.getBoolean("requested");
            fromWebsite = bundle.getBoolean("fromWebsite");
            pendingPin = bundle.getString("pendingPin");
        } else {
            handleLink(getIntent());
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleLink(intent);
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("requested", requested);
        state.putBoolean("fromWebsite", fromWebsite);
        state.putString("pendingPin", pendingPin);
    }

    private void handleLink(Intent intent) {
        Uri link = intent.getData();
        if (link == null || !"krikbuzz-score".equals(link.getScheme()) || !"pin".equals(link.getHost())) return;
        String value = link.getQueryParameter("url");
        if (value == null || value.length() > 2048) return;
        Uri target = Uri.parse(value);
        String match = target.isHierarchical() ? target.getQueryParameter("match") : null;
        if (!"https".equals(target.getScheme()) || target.getHost() == null || target.getUserInfo() != null ||
            match == null || !match.matches("espn-[0-9]+-[0-9]+")) return;
        fromWebsite = true;
        pendingPin = value;
    }

    private void requestPin() {
        String url = server.getText().toString().trim().replaceAll("/+$", "");
        Uri endpoint = Uri.parse(url);
        if (!"https".equals(endpoint.getScheme()) || endpoint.getHost() == null) {
            server.setError("Enter an HTTPS match-server URL");
            return;
        }
        getSharedPreferences("score", MODE_PRIVATE).edit().putString("server", url).apply();
        if (!Settings.canDrawOverlays(this)) {
            requested = true;
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            return;
        }
        startPinned();
    }

    private void startPinned() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED &&
                !getSharedPreferences("score", MODE_PRIVATE).getBoolean("notificationAsked", false)) {
            getSharedPreferences("score", MODE_PRIVATE).edit().putBoolean("notificationAsked", true).apply();
            requestPermissions(new String[] {android.Manifest.permission.POST_NOTIFICATIONS}, 1);
            return;
        }
        startForegroundService(new Intent(this, ScoreService.class));
        if (fromWebsite) finish();
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] grants) {
        super.onRequestPermissionsResult(request, permissions, grants);
        if (request == 1 && Settings.canDrawOverlays(this)) startPinned();
    }

    @Override protected void onResume() {
        super.onResume();
        if (pendingPin != null) {
            server.setText(pendingPin);
            pendingPin = null;
            server.post(this::requestPin);
            return;
        }
        if (requested && Settings.canDrawOverlays(this)) {
            requested = false;
            startPinned();
        }
    }
}
