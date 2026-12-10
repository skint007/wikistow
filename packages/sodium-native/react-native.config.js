// How React Native's autolinking builds this package into the phone app.
//
// On Android the module is C++ alone, which the autolinking takes from these
// three names: the folder with its CMake file (under `android/`), the target
// in it, and the header whose class of the same name is the module. On iOS it
// finds `WikistowSodium.podspec` by itself.
module.exports = {
  dependency: {
    platforms: {
      android: {
        cxxModuleCMakeListsPath: 'CMakeLists.txt',
        cxxModuleCMakeListsModuleName: 'wikistow_sodium',
        cxxModuleHeaderName: 'WikistowSodium',
      },
    },
  },
};
