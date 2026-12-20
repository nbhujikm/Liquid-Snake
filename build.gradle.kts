import org.jetbrains.kotlin.gradle.plugin.mpp.apple.XCFramework

plugins {
    id("com.android.library") version "8.9.2" apply false
    kotlin("multiplatform") version "2.1.21" apply false
}

// Package the same shared sources for both devices and simulators.
project(":shared") {
    pluginManager.withPlugin("org.jetbrains.kotlin.multiplatform") {
        val framework = XCFramework("LiquidSnakeCore")
        extensions.configure<org.jetbrains.kotlin.gradle.dsl.KotlinMultiplatformExtension> {
            targets.withType<org.jetbrains.kotlin.gradle.plugin.mpp.KotlinNativeTarget>().all {
                if (konanTarget.family == org.jetbrains.kotlin.konan.target.Family.IOS) {
                    binaries.framework {
                        baseName = "LiquidSnakeCore"
                        isStatic = true
                        framework.add(this)
                    }
                }
            }
        }
    }
}

// Keep the platform facade outside the shared source tree.
project(":shared") {
    // Include suppressed coroutine failures in the offline CI test report.
    tasks.withType<Test>().matching { it.name == "desktopTest" }.configureEach {
        if (System.getenv("GITHUB_ACTIONS") == "true" && System.getenv("LIQUID_SNAKE_LIVE_NET") != "1") {
            testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
        }
    }
    pluginManager.withPlugin("org.jetbrains.kotlin.multiplatform") {
        extensions.configure<org.jetbrains.kotlin.gradle.dsl.KotlinMultiplatformExtension> {
            sourceSets.matching { it.name == "iosMain" || it.name == "desktopMain" }.all {
                kotlin.srcDir(rootProject.file("ios/bridge"))
            }
            sourceSets.matching { it.name == "desktopTest" }.all {
                kotlin.srcDir(rootProject.file("ios/tests"))
            }
        }
    }
}
