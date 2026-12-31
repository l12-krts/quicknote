plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.compose.compiler)
}

android {
  namespace = "com.l12.quicknote"
  compileSdk { version = release(37) { minorApiLevel = 2 } }

  defaultConfig {
    applicationId = "com.l12.quicknote"
    minSdk = 26
    targetSdk = 36
    // A build's number and full version are given by its workflow.
    versionCode = providers.gradleProperty("versionCode").getOrElse("1").toInt()
    versionName = providers.gradleProperty("versionName").getOrElse("4.0.0")
    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
  }

  // An update only installs over the app when both are signed with the same key.
  val keystore = providers.environmentVariable("QUICKNOTE_KEYSTORE").orNull
  signingConfigs {
    if (keystore != null) create("release") {
      storeFile = file(keystore)
      storePassword = providers.environmentVariable("QUICKNOTE_KEYSTORE_PASSWORD").get()
      keyAlias = "quicknote"
      keyPassword = storePassword
    }
  }
  buildTypes {
    release { signingConfig = signingConfigs.getByName(if (keystore != null) "release" else "debug") }
  }

  buildFeatures {
    compose = true
    buildConfig = true
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  testOptions {
    unitTests {
      isIncludeAndroidResources = true
      all {
        it.maxHeapSize = "1500m"
        it.maxParallelForks = 2
        // Screens are drawn as the phone's graphics chip would, with blur and shaders.
        it.systemProperty("robolectric.pixelCopyRenderMode", "hardware")
        it.systemProperty("pictures", layout.buildDirectory.dir("pictures").get().asFile.path)
      }
    }
  }
}

dependencies {
  implementation(project(":core"))
  implementation(platform(libs.compose.bom))
  implementation(libs.compose.ui)
  implementation(libs.compose.foundation)
  implementation(libs.compose.material3)
  implementation(libs.androidx.activity)
  implementation(libs.androidx.core)
  implementation(libs.androidx.work)
  implementation(libs.coroutines.android)
  implementation(libs.jlatexmath)

  testImplementation(libs.junit)
  testImplementation(libs.robolectric)
  testImplementation(libs.androidx.test.core)
  testImplementation(libs.androidx.test.espresso)
  testImplementation(platform(libs.compose.bom))
  testImplementation(libs.compose.ui.test)
  debugImplementation(libs.compose.ui.test.manifest)

  androidTestImplementation(libs.androidx.test.core)
  androidTestImplementation(libs.androidx.test.runner)
  androidTestImplementation(libs.androidx.test.junit)
  androidTestImplementation(libs.androidx.test.uiautomator)
}
