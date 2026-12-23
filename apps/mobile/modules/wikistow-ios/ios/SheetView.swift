import ExpoModulesCore
import UIKit

/// Put in a React Native `Modal` shown as a page sheet, makes the sheet as
/// tall as what it holds, with the system's grabber and background. React
/// Native shows the sheet, and knows no size for it but the whole screen.
final class SheetView: ExpoView {
  /// What the sheet holds, in points, the safe area below it left out.
  var height: Double = 0 {
    didSet { if height != oldValue { apply(animated: oldValue > 0) } }
  }
  /// The palette shown, which may not be the system's.
  var dark = false {
    didSet { apply(animated: false) }
  }

  private static let own = UISheetPresentationController.Detent.Identifier("content")

  override func didMoveToWindow() {
    super.didMoveToWindow()
    apply(animated: false)
  }

  private var controller: UIViewController? {
    var next: UIResponder? = self.next
    while let each = next {
      if let controller = each as? UIViewController { return controller }
      next = each.next
    }
    return nil
  }

  private func apply(animated: Bool) {
    guard let controller, let sheet = controller.sheetPresentationController else { return }
    controller.overrideUserInterfaceStyle = dark ? .dark : .light
    guard height > 0 else { return }
    let height = height
    let change = {
      sheet.detents = [
        .custom(identifier: Self.own) { context in min(height, context.maximumDetentValue) }
      ]
      sheet.prefersGrabberVisible = true
    }
    if animated && window != nil { sheet.animateChanges(change) } else { change() }
  }
}
