package io.guitarstudio.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // WebView 는 기본으로 시스템 글꼴 크기를 웹 글자에 곱한다. 화면은 CSS px 기준으로 맞췄으므로
        // 글꼴 배율을 100% 로 고정해 좁은 화면(폴드 커버 등)에서 글자가 칸 밖으로 밀리지 않게 한다.
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().getSettings().setTextZoom(100);
        }
    }
}
