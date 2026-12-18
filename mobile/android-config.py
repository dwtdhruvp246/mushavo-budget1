"""Apply Android pilot settings to a fresh Capacitor project. No release credentials."""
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
for key, value in {
    'allowBackup':'false', 'fullBackupContent':'false', 'usesCleartextTraffic':'false',
    'dataExtractionRules':'@xml/extraction_rules', 'icon':'@mipmap/mushavo',
    'roundIcon':'@mipmap/mushavo'
}.items():
    app.set(A + key, value)
app.find('activity').set(A + 'windowSoftInputMode','adjustResize')
tree.write(manifest, encoding='utf-8', xml_declaration=True)
(res/'xml').mkdir(exist_ok=True)
excludes = ''.join('<exclude domain="'+kind+'" path="."/>' for kind in
                   ('root','file','database','sharedpref','external','device_root','device_file','device_database','device_sharedpref'))
(res/'xml/extraction_rules.xml').write_text('<data-extraction-rules><cloud-backup>'+excludes+
  '</cloud-backup><device-transfer>'+excludes+'</device-transfer></data-extraction-rules>\n')

activity = main / 'java/com/mushavobudget/pilot/MainActivity.java'
activity.write_text('''package com.mushavobudget.pilot;

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle state) {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        registerPlugin(MushavoPrintPlugin.class);
        registerPlugin(MushavoSessionPlugin.class);
        super.onCreate(state);
    }
}
''')
shutil.copy('MushavoPrintPlugin.java', activity.with_name('MushavoPrintPlugin.java'))
shutil.copy('MushavoSessionPlugin.java', activity.with_name('MushavoSessionPlugin.java'))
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
text, count = re.subn(r'(?m)^(\s*versionName\s+)"[^"]+"',rf'\g<1>"{version}-pilot"',gradle.read_text())
assert count == 1
text, count = re.subn(r'(?m)^(\s*versionCode\s+)\d+',rf'\g<1>{code}',text)
assert count == 1
gradle.write_text(text)
