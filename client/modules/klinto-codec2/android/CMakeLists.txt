cmake_minimum_required(VERSION 3.18)
project(klintocodec2 C)

# Исходники общие с iOS (каталог ios/).
set(SRC ${CMAKE_CURRENT_SOURCE_DIR}/../ios)
file(GLOB CODEC2_SOURCES ${SRC}/codec2/*.c)

add_library(klintocodec2 SHARED ${SRC}/kc2.c ${CMAKE_CURRENT_SOURCE_DIR}/src/main/cpp/kc2_jni.c ${CODEC2_SOURCES})
target_include_directories(klintocodec2 PRIVATE ${SRC} ${SRC}/codec2)
target_compile_definitions(klintocodec2 PRIVATE GIT_HASH="1.2.0")
target_compile_options(klintocodec2 PRIVATE -O3 -w -std=gnu11)
target_link_libraries(klintocodec2 m)
# Совместимость с устройствами, где страница памяти 16 КБ.
target_link_options(klintocodec2 PRIVATE "-Wl,-z,max-page-size=16384")
