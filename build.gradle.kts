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
