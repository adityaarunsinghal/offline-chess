# The pinned toolchain that builds the official unsigned APK.
#
# It follows F-Droid's build server (fdroidserver buildserver/Dockerfile): Debian trixie on amd64
# with Debian's default JDK. Every input is pinned: the base image by digest, Debian packages by a
# snapshot.debian.org timestamp, and Node and the Android SDK archives by SHA-256.
# To move a pin, change its value here and rebuild.
#
# Google publishes the Android build-tools for Linux only as x86-64 binaries, so the image is
# amd64 on every host. Docker runs it under emulation on Apple Silicon and other arm64 machines.
ARG IMAGE_PLATFORM=linux/amd64
FROM --platform=${IMAGE_PLATFORM} debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

ARG DEBIAN_SNAPSHOT=20261221T000000Z
# Node 24 is the LTS line to use here. The x64 build of Node 26 (26.0.0 to 26.15.1) computes
# 2154299392 * 0.25 as 0 under Docker Desktop's Rosetta emulation on Apple Silicon, which stops npm.
ARG NODE_VERSION=24.24.0
# From https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
ARG NODE_SHA256=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937
# SHA-256 from F-Droid's android-sdk-transparency-log (signed/checksums.json). The SHA-1 values
# in Google's own index, https://dl.google.com/android/repository/repository2-3.xml, are
# b0b6376977657e8ad9b969bacf4093601da2c6fb and 2c1a80dd4d9f7d0e6dd336ec603d9b5c55a6f576.
ARG BUILD_TOOLS_ZIP=build-tools_r36_linux.zip
ARG BUILD_TOOLS_SHA256=5d9ac77fb6ff43d9da518a337b4fcf8f9097113df531d99ccefe80ef7ce8250b
ARG PLATFORM_ZIP=platform-36_r02.zip
ARG PLATFORM_SHA256=37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e

ENV LANG=C.UTF-8 LC_ALL=C.UTF-8 TZ=UTC DEBIAN_FRONTEND=noninteractive

# apt checks package signatures itself, so the snapshot archive can be read over plain HTTP
# before ca-certificates is installed. apksigcopier is the tool F-Droid compares signatures with,
# and Node's Linux binary needs libatomic.
RUN rm -f /etc/apt/sources.list.d/debian.sources \
 && printf '%s\n' \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} trixie main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT} trixie-updates main" \
    "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT} trixie-security main" \
    > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
    apksigcopier ca-certificates curl libatomic1 openjdk-21-jdk-headless unzip \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSLo /tmp/node.tar.gz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/node \
 && tar -xzf /tmp/node.tar.gz -C /opt/node --strip-components=1 \
 && rm /tmp/node.tar.gz

# Downloading these archives accepts the Android SDK licence, as sdkmanager would.
RUN mkdir -p /opt/android-sdk/build-tools /opt/android-sdk/platforms /tmp/sdk \
 && curl -fsSLo /tmp/sdk/build-tools.zip "https://dl.google.com/android/repository/${BUILD_TOOLS_ZIP}" \
 && curl -fsSLo /tmp/sdk/platform.zip "https://dl.google.com/android/repository/${PLATFORM_ZIP}" \
 && echo "${BUILD_TOOLS_SHA256}  /tmp/sdk/build-tools.zip" | sha256sum -c - \
 && echo "${PLATFORM_SHA256}  /tmp/sdk/platform.zip" | sha256sum -c - \
 && unzip -q /tmp/sdk/build-tools.zip -d /tmp/sdk/build-tools \
 && unzip -q /tmp/sdk/platform.zip -d /tmp/sdk/platform \
 && mv /tmp/sdk/build-tools/* /opt/android-sdk/build-tools/36.0.0 \
 && mv /tmp/sdk/platform/* /opt/android-sdk/platforms/android-36 \
 && rm -rf /tmp/sdk \
 && test -x /opt/android-sdk/build-tools/36.0.0/aapt2 \
 && test -f /opt/android-sdk/platforms/android-36/android.jar

ENV JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    ANDROID_HOME=/opt/android-sdk \
    PATH=/opt/node/bin:/opt/android-sdk/build-tools/36.0.0:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
