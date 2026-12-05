Pod::Spec.new do |s|
  s.name           = 'KlintoGlass'
  s.version        = '1.0.0'
  s.summary        = 'Liquid Glass (iOS 26) для Kinto'
  s.description    = s.summary
  s.license        = 'MIT'
  s.author         = 'Kinto'
  s.homepage       = 'https://github.com/BAZESHOT1/Kinto-app'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/BAZESHOT1/Kinto-app.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
