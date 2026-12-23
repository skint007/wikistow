Pod::Spec.new do |s|
  s.name           = 'WikistowIos'
  s.version        = '1.0.0'
  s.summary        = "iOS's context menu and sheet sizes for the WikiStow app"
  s.license        = 'MIT'
  s.author         = 'WikiStow'
  s.homepage       = 'https://github.com/skint007/wikistow'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
