require 'json'

# The iOS build of the phone app's libsodium binding. CocoaPods compiles
# libsodium's source and the C++ module in `cpp/` into one static library.

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

# libsodium's source: the release pinned in `libsodium.json`, downloaded once
# and refused unless its SHA-256 matches. This runs at `pod install`.
fetched = `node "#{File.join(__dir__, 'scripts', 'fetch-libsodium.mjs')}"`
raise "libsodium's source could not be fetched (scripts/fetch-libsodium.mjs)" unless $?.success?
source = File.join(fetched.strip, 'src', 'libsodium')
libsodium = Pathname.new(source).relative_path_from(Pathname.new(__dir__)).to_s
config = File.join(__dir__, 'cpp', 'libsodium-config.h')

Pod::Spec.new do |s|
  s.name = 'WikistowSodium'
  s.version = package['version']
  s.summary = "libsodium for the WikiStow phone app, compiled from libsodium's source."
  s.homepage = 'https://github.com/skint007/wikistow'
  s.license = package['license']
  s.author = 'WikiStow'
  s.platforms = { :ios => min_ios_version_supported }
  s.source = { :git => 'https://github.com/skint007/wikistow.git', :tag => "v#{s.version}" }

  s.subspec 'libsodium' do |sodium|
    # Every C file, as libsodium's own `build.zig` takes them: each picks at
    # compile time whether its code is for this processor.
    sodium.source_files = "#{libsodium}/**/*.{c,h,S}"
    # libsodium has several headers of one name in different folders. Kept out
    # of the pod's shared header folder, where they would overwrite each other.
    sodium.project_header_files = "#{libsodium}/**/*.h"
    # In place of running `configure` (see the header). Then libsodium's own
    # headers, which its files ask for by bare names such as "utils.h":
    # -iquote puts them ahead of every other folder. Then the flags
    # `configure` and `build.zig` compile with. -O3 in debug builds too:
    # without it the passphrase key takes several times as long.
    sodium.compiler_flags = [
      "-include \"#{config}\"",
      "-iquote \"#{source}/include/sodium\"",
      "-iquote \"#{source}/include\"",
      '-DSODIUM_STATIC=1',
      '-O3',
      '-fvisibility=hidden',
      '-fno-strict-aliasing',
      '-fno-strict-overflow',
      '-fwrapv',
      '-fstack-protector',
      '-flax-vector-conversions',
      '-Wno-deprecated-declarations',
      '-Wno-unknown-pragmas',
      '-Wno-unused-command-line-argument',
    ].join(' ')
  end

  s.subspec 'module' do |binding|
    binding.dependency 'WikistowSodium/libsodium'
    binding.source_files = 'cpp/**/*.{h,cpp}', 'ios/**/*.{h,mm}'
    # C++ headers, which the pod's shared header, read as Objective-C, can't take.
    binding.project_header_files = 'cpp/**/*.h', 'ios/**/*.h'
    binding.exclude_files = 'cpp/libsodium-config.h'
    binding.compiler_flags = '-DSODIUM_STATIC=1'
  end

  s.pod_target_xcconfig = {
    # Xcode's header maps find a header by its bare name anywhere in the
    # project, ahead of every folder named here. React Native has a utils.h
    # too, and libsodium's files were given that one.
    'USE_HEADERMAP' => 'NO',
    # For the module: <sodium.h> and its own header.
    'HEADER_SEARCH_PATHS' => [
      "\"$(PODS_TARGET_SRCROOT)/#{libsodium}/include\"",
      '"$(PODS_TARGET_SRCROOT)/cpp"',
    ].join(' '),
  }

  install_modules_dependencies(s)
end
