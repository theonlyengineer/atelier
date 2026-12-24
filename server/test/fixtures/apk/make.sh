#!/bin/sh
# Rebuilds the sample APKs the store tests publish: no code, one label, one icon.
# Needs ANDROID_HOME. The keys are throwaway and made here each time.
set -e
here=$(cd "$(dirname "$0")" && pwd)
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)
jar=$(ls -d "$ANDROID_HOME"/platforms/android-*/android.jar | sort -V | tail -1)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/res/values" "$work/res/mipmap-xxhdpi"
echo '<resources><string name="app_name">Sample Notes</string></resources>' > "$work/res/values/s.xml"
node -e '
const zlib=require("zlib"),fs=require("fs"),n=96
const crc=b=>{let c=~0;for(const x of b){c^=x;for(let i=0;i<8;i++)c=(c>>>1)^(0xedb88320&-(c&1))}return (~c)>>>0}
const chunk=(t,d)=>{const h=Buffer.alloc(4);h.writeUInt32BE(d.length);const body=Buffer.concat([Buffer.from(t),d]),c=Buffer.alloc(4);c.writeUInt32BE(crc(body));return Buffer.concat([h,body,c])}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(n,0);ihdr.writeUInt32BE(n,4);ihdr[8]=8;ihdr[9]=2
const raw=Buffer.alloc(n*(1+n*3));for(let y=0;y<n;y++)for(let x=0;x<n;x++){const i=y*(1+n*3)+1+x*3,in_=x>24&&x<72&&y>24&&y<72;raw.set(in_?[255,255,255]:[44,110,90],i)}
fs.writeFileSync(process.argv[1],Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),chunk("IHDR",ihdr),chunk("IDAT",zlib.deflateSync(raw)),chunk("IEND",Buffer.alloc(0))]))
' "$work/res/mipmap-xxhdpi/ic_launcher.png"
"$tools/aapt2" compile --dir "$work/res" -o "$work/res.zip"
for key in a b; do
  keytool -genkeypair -keystore "$work/$key.jks" -storepass sample -keypass sample -alias k -keyalg RSA -keysize 2048 -validity 10000 -dname CN=sample-$key 2>/dev/null
done
# name versionCode versionName key extra-application-attribute v1only
build() {
  cat > "$work/AndroidManifest.xml" <<XML
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.sample.notes">
  <application android:label="@string/app_name" android:icon="@mipmap/ic_launcher" android:hasCode="false" $5>
    <activity android:name="android.app.Activity" android:exported="true">
      <intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter>
    </activity>
  </application>
</manifest>
XML
  "$tools/aapt2" link -o "$work/u.apk" -I "$jar" --manifest "$work/AndroidManifest.xml" \
    --min-sdk-version 26 --target-sdk-version 35 --version-code "$2" --version-name "$3" "$work/res.zip"
  "$tools/zipalign" -f 4 "$work/u.apk" "$work/z.apk"
  if [ -n "$6" ]; then schemes="--min-sdk-version 21 --v1-signing-enabled true --v2-signing-enabled false --v3-signing-enabled false"; else schemes=""; fi
  "$tools/apksigner" sign $schemes --ks "$work/$4.jks" --ks-pass pass:sample --out "$here/$1.apk" "$work/z.apk"
  rm -f "$here/$1.apk.idsig"
}
build v1 1 1.0 a "" ""
build v2 2 1.1 a "" ""
build other-key 3 1.2 b "" ""
build test-only 4 1.3 a 'android:testOnly="true"' ""
build old-signature 5 1.4 a "" yes
