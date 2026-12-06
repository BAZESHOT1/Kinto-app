Pod::Spec.new do |s|
  s.name           = 'KlintoCodec2'
  s.version        = '1.0.0'
  s.summary        = 'Codec2 1.2.0 для звонков Kinto через kMesh'
  s.description    = s.summary
  s.license        = 'LGPL-2.1'
  s.author         = 'Kinto'
  s.homepage       = 'https://github.com/BAZESHOT1/Kinto-app'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.4'
  s.source         = { git: 'https://github.com/BAZESHOT1/Kinto-app.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # libopus: библиотека react-native-audio-api подключает его в приложение целиком
  s.dependency 'RNAudioAPI'

  s.source_files = '**/*.{h,c,swift}'
  s.public_header_files = 'kc2.h', 'kop.h'
  # заголовки Codec2 лежат в своём каталоге и не должны смешиваться с чужими
  s.preserve_paths = 'codec2/**/*'
  s.compiler_flags = '-w'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'HEADER_SEARCH_PATHS' => '"$(PODS_TARGET_SRCROOT)/codec2" "$(PODS_TARGET_SRCROOT)/../../../node_modules/react-native-audio-api/common/cpp/audioapi/external/include/opus"',
    'GCC_PREPROCESSOR_DEFINITIONS' => '$(inherited) GIT_HASH=\\"1.2.0\\"',
    'GCC_OPTIMIZATION_LEVEL' => '3'
  }
end
