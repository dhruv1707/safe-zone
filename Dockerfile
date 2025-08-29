# syntax=docker/dockerfile:1

######## Stage 1: download the two PBFs
FROM osrm/osrm-backend:latest AS fetch
WORKDIR /data
# ADD https://download.geofabrik.de/asia/india/central-zone-latest.osm.pbf        /data/central.pbf
ADD https://download.geofabrik.de/asia/india/north-eastern-zone-latest.osm.pbf  /data/merged.osm.pbf

######## Stage 2: merge with osmium (not in the OSRM image)
# FROM ubuntu:22.04 AS merge
# WORKDIR /work
# RUN apt-get update && apt-get install -y --no-install-recommends osmium-tool ca-certificates \
#     && rm -rf /var/lib/apt/lists/*
# COPY --from=fetch /data/central.pbf   /work/central.pbf
# COPY --from=fetch /data/northeast.pbf /work/northeast.pbf
# RUN osmium merge central.pbf northeast.pbf -o merged.osm.pbf --overwrite

######## Stage 3: OSRM preprocess (walking)
FROM osrm/osrm-backend:latest AS osrmdata
WORKDIR /data
COPY --from=fetch /data/merged.osm.pbf /data/merged.osm.pbf
# Built-in walking profile path is /opt/foot.lua
RUN osrm-extract  -p /opt/foot.lua /data/merged.osm.pbf \
    && osrm-partition            /data/merged.osrm \
    && osrm-customize            /data/merged.osrm

######## Stage 4: runtime
FROM osrm/osrm-backend:latest
WORKDIR /data
COPY --from=osrmdata /data/merged.osrm* /data/
EXPOSE 5000
CMD ["osrm-routed","--algorithm","MLD","/data/merged.osrm"]