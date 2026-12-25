package de.com.yoowee.chat;

import android.os.Bundle;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        registerPlugin(AppSurfacePlugin.class);
        registerPlugin(CallAudioPlugin.class);
        registerPlugin(NativeRealtimePlugin.class);
        super.onCreate(savedInstanceState);

        PluginHandle surface = getBridge().getPlugin("AppSurface");
        if (surface != null && surface.getInstance() instanceof AppSurfacePlugin) {
            AppSurfacePlugin plugin = (AppSurfacePlugin) surface.getInstance();
            splash.setKeepOnScreenCondition(plugin::isStarting);
        }
    }
}
