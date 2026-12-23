import ExpoModulesCore
import UIKit

/// Put in a React Native `Modal` shown as a page sheet, makes the sheet as
/// tall as what it holds, with the system's grabber and background, and says
/// how much of it can be seen. React Native shows the sheet, and knows no
/// size for it but the whole screen.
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

  /// The height that can be seen: over the safe area, and the keyboard.
  let onRoom = EventDispatcher()
  private var room: CGFloat = -1
  private var keyboard: CGRect?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    for name in [
      UIResponder.keyboardDidShowNotification, UIResponder.keyboardDidChangeFrameNotification,
      UIResponder.keyboardWillHideNotification,
    ] {
      NotificationCenter.default.addObserver(
        self, selector: #selector(keyboardMoved), name: name, object: nil)
    }
  }

  @objc private func keyboardMoved(_ note: Notification) {
    let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
    keyboard = note.name == UIResponder.keyboardWillHideNotification ? nil : end
    measure()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    apply(animated: false)
    measure()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    measure()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    measure()
  }

  private func measure() {
    guard let window, bounds.height > 0 else { return }
    var covered = safeAreaInsets.bottom
    if let keyboard {
      let shown = window.convert(keyboard, from: nil)
      let over = convert(shown, from: window)
      // Only the keyboard at the bottom: an iPad's may float, over the sheet
      // or beside it, where the person moves it out of the way.
      let docked = shown.width >= window.bounds.width - 1 && shown.maxY >= window.bounds.maxY - 1
      if docked && over.intersects(bounds) { covered = max(covered, bounds.maxY - over.minY) }
    }
    let now = max(0, (bounds.height - covered).rounded(.down))
    if now == room { return }
    room = now
    onRoom(["height": now])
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
