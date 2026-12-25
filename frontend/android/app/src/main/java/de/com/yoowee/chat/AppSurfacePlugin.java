package de.com.yoowee.chat;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.SystemClock;
import android.view.Window;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Keeps what the system draws around the WebView in the app's own theme, which may differ from the
 * phone's: the window behind the keyboard animation, and the splash until the first screen is ready.
 */
@CapacitorPlugin(name = "AppSurface")
public class AppSurfacePlugin extends Plugin {

    /** A slow start must never look like a hang: the splash gives way to the page after this. */
    private static final long MAX_SPLASH_MS = 2500;

    private final long startedAt = SystemClock.uptimeMillis();
    private volatile boolean ready = false;
    private Integer color = null;

    @Override
    public void load() {
        getBridge().getWebView().setBackgroundColor(ContextCompat.getColor(getContext(), R.color.window_background));
    }

    boolean isStarting() {
        return !ready && SystemClock.uptimeMillis() - startedAt < MAX_SPLASH_MS;
    }

    @PluginMethod
    public void ready(PluginCall call) {
        ready = true;
        call.resolve();
    }

    @PluginMethod
    public void setColor(PluginCall call) {
        final int parsed;
        try {
            parsed = Color.parseColor(call.getString("color", ""));
        } catch (IllegalArgumentException | StringIndexOutOfBoundsException error) {
            call.reject("Invalid color");
            return;
        }
        getActivity().runOnUiThread(() -> {
            color = parsed;
            paint();
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        // SystemBars repaints the window from the phone's theme on this event; ours goes last.
        getBridge().getWebView().post(this::paint);
    }

    @SuppressWarnings("deprecation")
    private void paint() {
        if (color == null) return;
        Window window = getActivity().getWindow();
        window.getDecorView().setBackgroundColor(color);
        getBridge().getWebView().setBackgroundColor(color);
        // From Android 15 the bar is always transparent; before 8.0 its icons cannot be dark.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.setNavigationBarColor(color);
        }
    }
}
