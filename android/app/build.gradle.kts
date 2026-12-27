plugins { id("com.android.application") version "9.5.3" }

android {
    namespace = "io.github.focus098xdd.khawhom"
    compileSdk = 35
    defaultConfig {
        applicationId = "io.github.focus098xdd.khawhom"
        minSdk = 30
        targetSdk = 35
        versionCode = 1
        versionName = "0.2.0"
    }
    // The same screens as the Windows app.
    sourceSets["main"].assets.directories.add("../../ui")
    buildTypes {
        // shortcut: signed with this computer's debug key, fine for installing on your own phones. A store needs its own key.
        release { signingConfig = signingConfigs["debug"] }
    }
}
