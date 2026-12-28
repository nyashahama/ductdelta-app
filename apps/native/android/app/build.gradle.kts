import com.android.build.api.variant.HostTestBuilder
import java.net.URI

plugins {
    id("com.android.application") version "9.5.3"
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10"
}

val buildNumber = providers.environmentVariable("DUCTDELTA_BUILD_NUMBER").orElse("2").get()
val configuredOrigin = providers.gradleProperty("ductDeltaOrigin").orElse("").get().lowercase()
val requestedListing = providers.gradleProperty("ductDeltaPlayStore")
val playStore = requestedListing.orElse("false").get()
require(playStore == "true" || playStore == "false") { "ductDeltaPlayStore must be true or false." }
val origin = configuredOrigin.removeSuffix("/")
if (configuredOrigin.isNotEmpty()) {
    require(origin.matches(Regex("https://[a-z0-9.-]+(:[0-9]{1,5})?"))) {
        "ductDeltaOrigin must be an HTTPS origin without credentials, path or query."
    }
    val address = URI(origin)
    val host = requireNotNull(address.host) { "Invalid ductDeltaOrigin host." }
    require(host != "localhost" && !host.endsWith(".localhost") && !host.endsWith(".") &&
        host != "0.0.0.0" && !host.startsWith("127.") && !host.all(Char::isDigit) &&
        host.length <= 253 && host.split('.').all { it.length in 1..63 } &&
        address.port != 0 && address.port <= 65535) { "Supply a valid non-local HTTPS API origin." }
}

android {
    namespace = "com.ductdelta.mobile"
    compileSdk { version = release(37) { minorApiLevel = 2 } }
    defaultConfig {
        applicationId = "com.ductdelta.mobile"
        minSdk = 26
        targetSdk = 36
        manifestPlaceholders["ductDeltaScheme"] = "ductdelta"
        versionCode = requireNotNull(buildNumber.toIntOrNull()?.takeIf {
            it in 1..2_100_000_000 && it.toString() == buildNumber
        }) { "DUCTDELTA_BUILD_NUMBER must be a decimal integer from 1 to 2100000000 without leading zeros." }
        versionName = "2.0.0"
        buildConfigField("String", "ORIGIN", "\"$origin\"")
    }
    buildTypes {
        debug {
            buildConfigField("boolean", "PLAY_STORE", "false")
            applicationIdSuffix = ".nativepreview"
            manifestPlaceholders["ductDeltaScheme"] = "ductdelta-preview"
        }
        release { buildConfigField("boolean", "PLAY_STORE", playStore) }
    }
    val checkServer = tasks.register("verifyReleaseOrigin") {
        doLast { check(origin.isNotEmpty()) { "Supply -PductDeltaOrigin=https://your-server" } }
    }
    tasks.matching { it.name == "preReleaseBuild" }.configureEach { dependsOn(checkServer) }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets["main"].assets.directories.add("../../shared")
}

// AGP defaults to debug tests. Exercise the listing flag on both release channels.
androidComponents.beforeVariants(androidComponents.selector().withBuildType("release")) { variant ->
    variant.hostTests.getValue(HostTestBuilder.UNIT_TEST_TYPE).enable = true
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.exifinterface:exifinterface:1.4.2")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20261213")
}

// Package the same Studio art and typefaces as the web client.
val brandDirectory = layout.buildDirectory.dir("generated/brand").get().asFile
val brand = tasks.register<Sync>("prepareBrand") {
    from("../../../mobile/assets") {
        include("studio.png", "icon.png","android-icon-background.png","android-icon-foreground.png")
        rename { it.replace("-", "_") }
        rename("icon.png", "launcher.png")
        into("drawable-nodpi")
    }
    from("../../../mobile/assets/fonts") {
        include("*.ttf")
        rename { it.lowercase().replace("-", "_") }
        into("font")
    }
    from("../../../mobile/assets/fonts/LICENSE.txt") {
        rename { "geist_license.txt" }
        into("raw")
    }
    into(brandDirectory)
}
android.sourceSets["main"].res.directories.add(brandDirectory.absolutePath)
tasks.named("preBuild") { dependsOn(brand) }

// Compare the requested channel with the generated BuildConfig in each variant.
tasks.withType<Test>().configureEach {
    requestedListing.orNull?.let { systemProperty("ductDeltaPlayStore", it) }
}

// JVM integration tests use java.net.http for PATCH on OpenJDK.
tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinJvmCompile>().configureEach {
    if (name.endsWith("UnitTestKotlin")) compilerOptions.noJdk.set(false)
}
