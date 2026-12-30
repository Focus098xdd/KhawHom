plugins { id("com.android.application") version "9.5.3" }

android {
    namespace = "io.github.focus098xdd.khawhom"
    compileSdk = 35
    defaultConfig {
        applicationId = "io.github.focus098xdd.khawhom"
        minSdk = 30
        targetSdk = 35
        versionCode = 6
        versionName = "KH3-0.5.0"
    }
    // The same screens as the Windows app.
    sourceSets["main"].assets.directories.add("../../ui")
    buildTypes {
        // shortcut: signed with this computer's debug key, fine for installing on your own phones. A store needs its own key.
        release {
            signingConfig = signingConfigs["debug"]
            isMinifyEnabled = true // leaves out the parts of Kotlin's library the app does not use, nearly all of it
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
}
