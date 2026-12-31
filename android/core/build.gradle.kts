plugins {
  alias(libs.plugins.kotlin.jvm)
  alias(libs.plugins.kotlin.serialization)
}

kotlin {
  compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
}

java {
  sourceCompatibility = JavaVersion.VERSION_17
  targetCompatibility = JavaVersion.VERSION_17
}

dependencies {
  api(libs.coroutines.core)
  api(libs.serialization.json)
  implementation(libs.okhttp)
  testImplementation(libs.junit)
}

tasks.test {
  // The vectors the desktop app's code makes, shared with the iOS app's tests.
  val vectors = rootProject.file("../ios/QuicknoteKit/Tests/QuicknoteKitTests/Vectors")
  inputs.dir(vectors)
  systemProperty("vectors", vectors.path)
  System.getenv("QN_SYNC_SERVER_BIN")?.let { environment("QN_SYNC_SERVER_BIN", it) }
  testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
