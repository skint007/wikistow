import ExpoModulesCore

/// What of iOS's own React Native has no view for (#1518): the menu a press
/// and hold opens, and the size of a sheet.
public final class WikistowIosModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WikistowIos")

    View(ContextMenuView.self) {
      ViewName("ContextMenu")
      Events("onChoose", "onOpenItem", "onHover")

      Prop("scope") { (view, scope: String) in view.scope = scope }
      Prop("sections") { (view, sections: [[MenuEntry]]) in view.sections = sections }
      Prop("fill") { (view, fill: UIColor?) in view.fill = fill }
    }

    View(SheetView.self) {
      ViewName("Sheet")
      Events("onRoom")

      Prop("height") { (view, height: Double) in view.height = height }
      Prop("dark") { (view, dark: Bool) in view.dark = dark }
    }
  }
}
