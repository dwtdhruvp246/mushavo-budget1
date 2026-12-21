"""Apply Android release settings to a fresh Capacitor project. No release credentials."""
from pathlib import Path
import json
import re
import shutil
import xml.etree.ElementTree as ET

main = Path('android/app/src/main')
res = main / 'res'
ns = 'http://schemas.android.com/apk/res/android'
ET.register_namespace('android', ns)
A = '{' + ns + '}'
manifest = main / 'AndroidManifest.xml'
tree = ET.parse(manifest)
app = tree.find('application')
assert app is not None and app.find('activity') is not None
ET.SubElement(tree.getroot(),'uses-permission',{A+'name':'android.permission.POST_NOTIFICATIONS'})
ET.SubElement(tree.getroot(),'uses-permission',{A+'name':'android.permission.USE_BIOMETRIC'})
# Only the four public Android resources required by FirebaseApp. Never copy
# a server credential or service account into a mobile build.
client = json.loads(Path('firebase-client.json').read_text())
spec = {'projectId':'project_id','appId':'google_app_id',
        'apiKey':'google_api_key','messagingSenderId':'gcm_defaultSenderId'}
assert set(client) == set(spec)
assert re.fullmatch(r'[a-z][a-z0-9-]{4,29}', client['projectId'])
assert re.fullmatch(r'[0-9]{5,20}', client['messagingSenderId'])
assert re.fullmatch(r'1:'+client['messagingSenderId']+r':android:[0-9a-f]+',client['appId'])
assert re.fullmatch(r'AIza[A-Za-z0-9_-]{35}',client['apiKey'])
resources = ET.Element('resources')
for key,name in spec.items():
    ET.SubElement(resources,'string',{'name':name,'translatable':'false'}).text = client[key]
ET.ElementTree(resources).write(res/'values/mushavo_firebase.xml',encoding='utf-8',xml_declaration=True)
for flag in ['firebase_messaging_auto_init_enabled','firebase_analytics_collection_enabled',
             'firebase_data_collection_default_enabled','firebase_messaging_notification_delegation_enabled']:
    ET.SubElement(app,'meta-data',{A+'name':flag,A+'value':'false'})
service = ET.SubElement(app,'service',{A+'name':'.MushavoMessagingService',A+'exported':'false'})
ET.SubElement(ET.SubElement(service,'intent-filter'),'action',{A+'name':'com.google.firebase.MESSAGING_EVENT'})
(res/'drawable').mkdir(exist_ok=True)
(res/'drawable/ic_budget_alert.xml').write_text('''<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF" android:pathData="M3,21L3,3H7L12,11L17,3H21V21H17V10L12,18L7,10V21Z"/>
</vector>
''')
for key, value in {
    'allowBackup':'false', 'fullBackupContent':'false', 'usesCleartextTraffic':'false',
    'dataExtractionRules':'@xml/extraction_rules', 'icon':'@mipmap/mushavo',
    'roundIcon':'@mipmap/mushavo'
}.items():
    app.set(A + key, value)
launcher = app.find('activity')
launcher.set(A + 'windowSoftInputMode','adjustResize')
launcher.set(A + 'launchMode','singleTask')
# Only these two account email URLs route directly into the app.
# Purchases use the authenticated subscription page inside the workspace.
for path in ['/email/confirm/', '/email/reset/']:
    link = ET.SubElement(launcher,'intent-filter',{A+'autoVerify':'true'})
    ET.SubElement(link,'action',{A+'name':'android.intent.action.VIEW'})
    for category in ['DEFAULT','BROWSABLE']:
        ET.SubElement(link,'category',{A+'name':'android.intent.category.'+category})
    ET.SubElement(link,'data',{A+'scheme':'https',A+'host':'mushavobudget.com',A+'path':path})
tree.write(manifest, encoding='utf-8', xml_declaration=True)
(res/'xml').mkdir(exist_ok=True)
excludes = ''.join('<exclude domain="'+kind+'" path="."/>' for kind in
                   ('root','file','database','sharedpref','external','device_root','device_file','device_database','device_sharedpref'))
(res/'xml/extraction_rules.xml').write_text('<data-extraction-rules><cloud-backup>'+excludes+
  '</cloud-backup><device-transfer>'+excludes+'</device-transfer></data-extraction-rules>\n')

activity = main / 'java/com/mushavobudget/app/MainActivity.java'
activity.write_text('''package com.mushavobudget.app;

import android.os.Bundle;
import android.content.Intent;
import android.net.Uri;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    MushavoBiometricPlugin.Gate gate;
    MushavoProofPlugin proof;

    // An exported activity may also receive explicit, unverified intents.
    // Check the original encoded URL, never a partially decoded or rebuilt URL.
    private static Intent takeAccountLink(Intent source) {
        if (source == null || source.getData() == null) return null;
        String url = source.getDataString();
        source.setData(null);
        if (!Intent.ACTION_VIEW.equals(source.getAction()) ||
            (source.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0 ||
            url == null || url.length() > 240 ||
            !url.matches("https://mushavobudget[.]com/email/(confirm|reset)/#token_hash=[A-Za-z0-9_-]{32,160}")) {
            return null;
        }
        return new Intent(Intent.ACTION_VIEW, Uri.parse(url));
    }

    @Override
    protected void onCreate(Bundle state) {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        registerPlugin(MushavoPrintPlugin.class);
        registerPlugin(MushavoProofPlugin.class);
        registerPlugin(MushavoSessionPlugin.class);
        registerPlugin(MushavoBiometricPlugin.class);
        registerPlugin(MushavoPushPlugin.class);
        // Do not retain a one-use link in Bridge.getIntentUri across page
        // changes. The App plugin retains appUrlOpen until JS subscribes.
        Intent link = takeAccountLink(getIntent());
        MushavoMessagingService.capture(this, getIntent());
        super.onCreate(state);
        gate = new MushavoBiometricPlugin.Gate(this, getBridge().getWebView());
        getBridge().addWebViewListener(new WebViewListener() {
            @Override public void onPageStarted(android.webkit.WebView view) {
                if (proof != null) proof.closePreview();
                gate.protect();
            }
        });
        if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        if (state == null && link != null) super.onNewIntent(link);
    }
    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (gate != null) gate.focus(focused);
    }
    @Override
    public void onPause() {
        if (gate != null) gate.pause();
        if (proof != null) proof.closePreview();
        super.onPause();
    }
    @Override
    public void onResume() {
        super.onResume();
        if (gate != null) gate.resume();
    }
    @Override
    public void onStop() {
        if (gate != null) gate.stop();
        super.onStop();
    }
    @Override
    public void onNewIntent(Intent intent) {
        if (proof != null) proof.closePreview();
        Intent link = takeAccountLink(intent);
        if (link != null && gate != null) gate.protect();
        super.onNewIntent(link == null ? intent : link);
        MushavoMessagingService.capture(this,intent);
    }
}
''')
shutil.copy('MushavoPrintPlugin.java', activity.with_name('MushavoPrintPlugin.java'))
shutil.copy('MushavoSessionPlugin.java', activity.with_name('MushavoSessionPlugin.java'))
for name in ['MushavoProofPlugin.java','MushavoBiometricPlugin.java','MushavoPushPlugin.java','MushavoMessagingService.java']:
    shutil.copy(name, activity.with_name(name))
tests = Path('android/app/src/androidTest/java/com/mushavobudget/app')
tests.mkdir(parents=True,exist_ok=True)
shutil.copy('PushDeliveryTest.java', tests/'PushDeliveryTest.java')
# The maskable Budget PNG includes an opaque mint surround. Preserve its size and
# match that surround on the launcher and splash so the bitmap has no visible edge.
icon = Path('www/assets/pwa-icon-maskable-512.png')
for folder in ('mipmap-nodpi','drawable-nodpi','mipmap-anydpi-v26','drawable-v26'):
    (res/folder).mkdir(exist_ok=True)
shutil.copyfile(icon, res/'mipmap-nodpi/mushavo.png')
shutil.copyfile(icon, res/'drawable-nodpi/mushavo_mark.png')
(res/'values/mushavo_icon.xml').write_text(
    '<resources><color name="mushavo_icon_background">#F5FFFD</color></resources>\n')
# The artwork extends 200px from centre. Its adaptive radius after insetting is
# 200 / 512 * 108 * 0.76 = 32.06dp, inside the 33dp safe radius.
(res/'drawable-v26/mushavo_foreground.xml').write_text("""<inset xmlns:android="http://schemas.android.com/apk/res/android"
    android:inset="12%" android:drawable="@drawable/mushavo_mark" />
""")
# Pre-26 startup screens use the fixed-size fallback. Legacy launchers take the raw PNG.
(res/'drawable/mushavo_foreground.xml').write_text("""<inset xmlns:android="http://schemas.android.com/apk/res/android"
    android:inset="32dp" android:drawable="@drawable/mushavo_mark" />
""")
(res/'mipmap-anydpi-v26/mushavo.xml').write_text("""<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/mushavo_icon_background" />
    <foreground android:drawable="@drawable/mushavo_foreground" />
</adaptive-icon>
""")
for old in res.glob('drawable*/splash.png'):
    old.unlink()
(res/'drawable/splash.xml').write_text('''<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@color/mushavo_icon_background"/>
    <item android:width="144dp" android:height="144dp" android:gravity="center"
          android:drawable="@drawable/mushavo_mark"/>
</layer-list>
''')
styles = res / 'values/styles.xml'
tree = ET.parse(styles)
launch = tree.find(".//style[@name='AppTheme.NoActionBarLaunch']")
assert launch is not None
for name,value in [('windowSplashScreenAnimatedIcon','@drawable/mushavo_foreground'),
                   ('windowSplashScreenBackground','@color/mushavo_icon_background'),
                   ('postSplashScreenTheme','@style/AppTheme.NoActionBar')]:
    item = launch.find("item[@name='"+name+"']")
    if item is None:
        item = ET.SubElement(launch,'item',{'name':name})
    item.text = value
tree.write(styles, encoding='utf-8', xml_declaration=True)
package = json.loads(Path('package.json').read_text())
version, code = package['version'], package['androidVersionCode']
assert re.fullmatch(r'\d+\.\d+\.\d+',version) and isinstance(code,int) and code > 2
gradle = Path('android/app/build.gradle')
text, count = re.subn(r'(?m)^(\s*versionName\s+)"[^"]+"',rf'\g<1>"{version}"',gradle.read_text())
assert count == 1
text, count = re.subn(r'(?m)^(\s*versionCode\s+)\d+',rf'\g<1>{code}',text)
assert count == 1
gradle.write_text(text + """
dependencies {
    implementation 'androidx.biometric:biometric:1.1.0'
    implementation 'com.google.firebase:firebase-messaging:25.1.3'
}
""")
