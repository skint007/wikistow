import ExpoModulesCore
import UIKit

struct MenuEntry: Record {
  @Field var key: String = ""
  @Field var label: String = ""
  @Field var symbol: String?
  @Field var destructive: Bool = false
}

/// A row that iOS lifts, with its menu, on a press and hold, or a secondary
/// click on an iPad. An open menu follows what is given, as when the app
/// learns meanwhile what may be done. A choice names its entry and what the
/// menu was opened for, never a place.
final class ContextMenuView: ExpoView, UIContextMenuInteractionDelegate {
  var scope = ""
  var sections: [[MenuEntry]] = [] {
    didSet { follow() }
  }
  /// Behind the row as it is lifted, as a row draws no background of its own.
  var fill: UIColor?

  let onChoose = EventDispatcher()
  let onOpenItem = EventDispatcher()
  let onHover = EventDispatcher()

  private lazy var interaction = UIContextMenuInteraction(delegate: self)
  /// What the menu on screen was opened for, while one is.
  private var openFor: String?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addInteraction(interaction)
    // A pointer's secondary click opens the menu with no touch before it,
    // which is when the entries are asked for otherwise.
    addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered)))
  }

  @objc private func hovered(_ recognizer: UIHoverGestureRecognizer) {
    if recognizer.state == .began { onHover([:]) }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    if sections.allSatisfy(\.isEmpty) { return nil }
    let scope = scope
    return UIContextMenuConfiguration(identifier: scope as NSString, previewProvider: nil) {
      [weak self] _ in self?.menu(for: scope)
    }
  }

  private func menu(for scope: String) -> UIMenu {
    UIMenu(
      children: sections.filter { !$0.isEmpty }.map { section in
        UIMenu(
          options: .displayInline,
          children: section.map { entry in
            UIAction(
              title: entry.label,
              image: entry.symbol.flatMap { UIImage(systemName: $0) },
              attributes: entry.destructive ? .destructive : []
            ) { [weak self] _ in
              self?.onChoose(["key": entry.key, "scope": scope])
            }
          })
      })
  }

  /// The menu on screen, with the entries given now, for the same row.
  private func follow() {
    guard let openFor, openFor == scope else { return }
    if sections.allSatisfy(\.isEmpty) {
      interaction.dismissMenu()
    } else {
      interaction.updateVisibleMenu { [weak self] shown in self?.menu(for: openFor) ?? shown }
    }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    highlightPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? { lifted() }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    dismissalPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? { lifted() }

  private func lifted() -> UITargetedPreview? {
    // A row the list took away meanwhile has nowhere to go back to.
    guard window != nil else { return nil }
    let parameters = UIPreviewParameters()
    parameters.backgroundColor = fill ?? .clear
    parameters.visiblePath = UIBezierPath(roundedRect: bounds, cornerRadius: 14)
    return UITargetedPreview(view: self, parameters: parameters)
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    willDisplayMenuFor configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    openFor = configuration.identifier as? String
    cancelPress()
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    willEndFor configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    openFor = nil
  }

  /// A tap on the lifted row opens it, as in the system's apps.
  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    willPerformPreviewActionForMenuWith configuration: UIContextMenuConfiguration,
    animator: any UIContextMenuInteractionCommitAnimating
  ) {
    let scope = configuration.identifier as? String ?? ""
    animator.addCompletion { [weak self] in self?.onOpenItem(["scope": scope]) }
  }

  /// Ends the touch for React Native, which follows it on its own and would
  /// take the finger's lift, once the menu is open, for a tap on the row.
  private func cancelPress() {
    var view: UIView? = self
    while let each = view {
      for recognizer in each.gestureRecognizers ?? []
      where NSStringFromClass(type(of: recognizer)).hasSuffix("SurfaceTouchHandler") {
        recognizer.isEnabled = false
        recognizer.isEnabled = true
      }
      view = each.superview
    }
  }
}
