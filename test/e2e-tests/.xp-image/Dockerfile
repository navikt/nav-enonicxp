# Set from the root gradle.properties by the build-xp-image script
ARG XP_VERSION
FROM enonic/xp:${XP_VERSION}-ubuntu

ARG NAVNO_JAR="navno.jar"
ARG TEST_DATA_JAR="navno-testdata.jar"

# Assuming this computer has 4 GB of RAM, set JVM heap to 30% of available heap or 1230 MB. Also enable JVM OOME heap dump
ENV XP_OPTS: -Xms1230M -Xmx1230M -XX:-HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/enonic-xp/home/data/oom.hprof

EXPOSE 8080 2609 4848

COPY config /enonic-xp/home/config

# The XP 8 image has no app.sh, so apps are installed through the deploy folder
ADD --chmod=644 https://repo.enonic.com/public/com/enonic/app/contentstudio/6.1.0/contentstudio-6.1.0.jar /enonic-xp/home/deploy/
ADD --chmod=644 https://repo.enonic.com/public/com/enonic/app/guillotine/9.0.0/guillotine-9.0.0.jar /enonic-xp/home/deploy/
COPY ${TEST_DATA_JAR} /enonic-xp/home/deploy/
# Deployed by the test setup when the test data has created the projects navno needs at startup
COPY ${NAVNO_JAR} /enonic-xp/home/
