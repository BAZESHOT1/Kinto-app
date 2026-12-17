import ExpoModulesCore
import UIKit

public class KlintoGlassModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KlintoGlass")

    // Стекло есть только в iOS 26 и в сборке, собранной с её SDK.
    Constants([
      "isAvailable": KlintoGlassView.isAvailable
    ])

    View(KlintoGlassView.self) {
      Prop("radius") { (view: KlintoGlassView, radius: Double?) in
        view.radius = CGFloat(radius ?? 0)
        view.setNeedsLayout()
      }
      Prop("clear") { (view: KlintoGlassView, clear: Bool?) in
        view.clear = clear ?? false
        view.invalidateEffect()
      }
      Prop("tint") { (view: KlintoGlassView, tint: UIColor?) in
        view.glassTint = tint
        view.invalidateEffect()
      }
      // Интерактивное стекло реагирует на касание (кнопки, вкладки, капсулы).
      Prop("interactive") { (view: KlintoGlassView, interactive: Bool?) in
        view.interactive = interactive ?? false
        view.invalidateEffect()
      }
      Prop("scheme") { (view: KlintoGlassView, scheme: String?) in
        view.overrideUserInterfaceStyle = scheme == "light" ? .light : scheme == "dark" ? .dark : .unspecified
        view.invalidateEffect()
      }
      // Прогрессивная маска края: непрозрачно у края экрана, прозрачно к внутренней границе.
      Prop("fade") { (view: KlintoGlassView, fade: String?) in
        view.fade = (fade == "top" || fade == "bottom" || fade == "left" || fade == "right") ? fade : nil
        view.setNeedsLayout()
      }
      // "glass" (по умолчанию) — нативное стекло iOS 26, если доступно; "blur" — обычный материал.
      Prop("material") { (view: KlintoGlassView, material: String?) in
        view.material = material == "blur" ? .blur : .glass
        view.invalidateEffect()
      }
      OnViewDidUpdateProps { (view: KlintoGlassView) in
        view.requestApply()
      }
    }
  }
}

/**
 * Отдельный модуль для контейнера «капель»: Expo Modules держит только одну
 * View-дефиницию на модуль (последняя побеждает), поэтому два нативных вида
 * живут в двух модулях одного пода.
 */
public class KlintoGlassContainerModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KlintoGlassContainer")

    Constants([
      "isAvailable": KlintoGlassContainerView.isAvailable
    ])

    // Контейнер «капель»: несколько UIGlassEffect внутри одного
    // UIGlassContainerEffect сливаются в общий силуэт, когда сближаются.
    View(KlintoGlassContainerView.self) {
      Prop("count") { (view: KlintoGlassContainerView, count: Int?) in
        view.setItemCount(count ?? 0)
      }
      Prop("activeIndex") { (view: KlintoGlassContainerView, index: Int?) in
        view.setActiveIndex(index ?? -1)
      }
      Prop("itemWidth") { (view: KlintoGlassContainerView, width: Double?) in
        view.itemWidth = CGFloat(width ?? 0)
        view.requestLayout()
      }
      Prop("itemHeight") { (view: KlintoGlassContainerView, height: Double?) in
        view.itemHeight = CGFloat(height ?? 0)
        view.requestLayout()
      }
      Prop("gap") { (view: KlintoGlassContainerView, gap: Double?) in
        view.itemGap = CGFloat(gap ?? 0)
        view.requestLayout()
      }
      Prop("padding") { (view: KlintoGlassContainerView, padding: Double?) in
        view.edgePadding = CGFloat(padding ?? 0)
        view.requestLayout()
      }
      Prop("radius") { (view: KlintoGlassContainerView, radius: Double?) in
        view.cornerRadius = CGFloat(radius ?? 0)
        view.requestLayout()
      }
      // Дистанция слияния капель: чем больше, тем раньше элементы «схлопываются».
      Prop("spacing") { (view: KlintoGlassContainerView, spacing: Double?) in
        view.mergeSpacing = CGFloat(spacing ?? 20)
        view.applySpacing()
      }
      Prop("scheme") { (view: KlintoGlassContainerView, scheme: String?) in
        view.scheme = scheme
        view.applyScheme()
      }
      Prop("tint") { (view: KlintoGlassContainerView, tint: UIColor?) in
        view.glassTint = tint
        view.applyTint()
      }
      Prop("interactive") { (view: KlintoGlassContainerView, interactive: Bool?) in
        view.interactive = interactive ?? true
        view.applyTint()
      }
      // Системное «Уменьшить движение» отключает перелёт капли (сам морфинг
      // остаётся мгновенной сменой позиции).
      Prop("animated") { (view: KlintoGlassContainerView, animated: Bool?) in
        view.animateTransitions = animated ?? true
      }
      OnViewDidUpdateProps { (view: KlintoGlassContainerView) in
        view.requestLayout()
      }
    }
  }
}

enum KlintoGlassMaterial {
  case glass
  case blur
}

final class KlintoGlassView: ExpoView {
  static var isAvailable: Bool {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      // На ранних бетах iOS 26 инициализатор UIGlassEffect падал на части устройств:
      // проверяем сам класс, прежде чем его создавать.
      return NSClassFromString("UIGlassEffect") != nil
    }
    #endif
    return false
  }

  private let effectView = UIVisualEffectView()
  private let fadeMask = CAGradientLayer()
  /** Эффект уже реально установлен в видимом окне. */
  private var installed = false
  /** Кэш применённого радиуса: не дёргаем cornerConfiguration на каждом layout. */
  private var appliedRadius: CGFloat = -1
  private var retryAttempt = 0
  private var retryScheduled = false
  var radius: CGFloat = 0
  var clear = false
  var interactive = false
  var glassTint: UIColor?
  var fade: String?
  var material: KlintoGlassMaterial = .glass

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // Стекло лежит фоном под содержимым React и касания не перехватывает.
    isUserInteractionEnabled = false
    effectView.isUserInteractionEnabled = false
    // React-дети вставляются в начало списка subviews: стекло не должно оказаться над ними.
    effectView.layer.zPosition = -1
    effectView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(effectView)
    fadeMask.startPoint = CGPoint(x: 0.5, y: 0)
    fadeMask.endPoint = CGPoint(x: 0.5, y: 1)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    effectView.frame = bounds
    installIfNeeded()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    retryAttempt = 0
    if window == nil {
      // Живое стекло, снятое с окна, оставляло состояние на супервью и ломало
      // следующие стеклянные вью: гасим эффект и маску при уходе.
      effectView.effect = nil
      layer.mask = nil
      installed = false
    } else {
      setNeedsLayout()
      scheduleRetry()
    }
  }

  func requestApply() {
    setNeedsLayout()
    scheduleRetry()
  }

  /** Параметры эффекта изменились (material/clear/tint/scheme): пересобрать стекло. */
  func invalidateEffect() {
    installed = false
    retryAttempt = 0
    effectView.effect = nil
    setNeedsLayout()
    scheduleRetry()
  }

  /**
   * UIKit молча пропускает установку стекла, если вью ещё не разложена или её
   * предки прозрачны (анимация входа), и сам повторно её не ставит. Пробуем в
   * layoutSubviews и несколько раз с нарастающей паузой после смены props/окна.
   */
  private func scheduleRetry() {
    guard !installed, !retryScheduled, window != nil else { return }
    // Бюджет повторов кончился, а стекло так и не встало (например, долгая
    // анимация презентации Modal): не оставляем поверхность пустой —
    // показываем обычный материал, как на старой iOS.
    if retryAttempt >= 6 {
      installFallbackBlur()
      return
    }
    retryScheduled = true
    let delay = min(0.35 * pow(2, Double(retryAttempt)), 4)
    retryAttempt += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self else { return }
      self.retryScheduled = false
      guard !self.installed, self.window != nil else { return }
      self.setNeedsLayout()
      self.scheduleRetry()
    }
  }

  /** Последний шанс: обычный UIBlurEffect, если нативное стекло не установилось. */
  private func installFallbackBlur() {
    guard !installed else { return }
    applyMaskAndCorners()
    installed = true
    effectView.effect = UIBlurEffect(style: .systemMaterial)
  }

  /** Суммарная прозрачность предков (учитывая идущую анимацию) — так же решает UIKit. */
  private var ancestorsVisible: Bool {
    if isHidden || alpha <= 0.02 { return false }
    var opacity: CGFloat = 1
    var view: UIView? = superview
    while let v = view {
      if v.isHidden { return false }
      // У анимируемого слоя берём фактическую (presentation) прозрачность,
      // иначе модель уже равна конечной 1 и анимация не учитывалась бы.
      opacity *= (v.layer.presentation()?.opacity).map { CGFloat($0) } ?? v.alpha
      view = v.superview
    }
    return opacity > 0.02
  }

  private func installIfNeeded() {
    if installed {
      applyMaskAndCorners()
      return
    }
    guard window != nil, bounds.width > 0, bounds.height > 0, ancestorsVisible else {
      // Геометрия/видимость ещё не готовы: ждём следующего layout или retry.
      scheduleRetry()
      return
    }
    applyMaskAndCorners()
    installed = true
    effectView.effect = nil
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), material == .glass, KlintoGlassView.isAvailable {
      let effect = UIGlassEffect(style: clear ? .clear : .regular)
      effect.tintColor = glassTint
      effect.isInteractive = interactive
      effectView.effect = effect
      return
    }
    #endif
    effectView.effect = UIBlurEffect(style: .systemMaterial)
  }

  private func applyMaskAndCorners() {
    effectView.frame = bounds
    if let fade {
      fadeMask.frame = bounds
      let opaque = UIColor.black.cgColor
      let soft = UIColor.black.withAlphaComponent(0.75).cgColor
      let lighter = UIColor.black.withAlphaComponent(0.35).cgColor
      let clearColor = UIColor.clear.cgColor
      // Прогрессивная маска: непрозрачно у края экрана, прозрачно к внутренней границе.
      // top/bottom — вертикальная рампа, left/right — горизонтальная.
      if fade == "top" {
        fadeMask.startPoint = CGPoint(x: 0.5, y: 0)
        fadeMask.endPoint = CGPoint(x: 0.5, y: 1)
        fadeMask.colors = [opaque, soft, lighter, clearColor]
      } else if fade == "bottom" {
        fadeMask.startPoint = CGPoint(x: 0.5, y: 0)
        fadeMask.endPoint = CGPoint(x: 0.5, y: 1)
        fadeMask.colors = [clearColor, lighter, soft, opaque]
      } else if fade == "left" {
        fadeMask.startPoint = CGPoint(x: 0, y: 0.5)
        fadeMask.endPoint = CGPoint(x: 1, y: 0.5)
        fadeMask.colors = [opaque, soft, lighter, clearColor]
      } else {
        fadeMask.startPoint = CGPoint(x: 0, y: 0.5)
        fadeMask.endPoint = CGPoint(x: 1, y: 0.5)
        fadeMask.colors = [clearColor, lighter, soft, opaque]
      }
      fadeMask.locations = [0, 0.35, 0.7, 1]
      // Маска на своей вью, а не на effectView: cornerConfiguration стекла
      // (iOS 26) может жить отдельно и не перетирать градиент.
      layer.mask = fadeMask
    } else {
      layer.mask = nil
    }
    guard radius != appliedRadius else { return }
    appliedRadius = radius
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      effectView.cornerConfiguration = .corners(radius: .fixed(Double(radius)))
      return
    }
    #endif
    effectView.layer.cornerRadius = radius
    effectView.clipsToBounds = true
  }
}

/**
 * Нативный контейнер «капель» для дока навигации (iOS 26+).
 *
 * UIGlassContainerEffect объединяет несколько UIGlassEffect-элементов в один
 * силуэт: пока элементы далеко, это отдельные капли; когда они сближаются,
 * контейнер сам перерисовывает их как одну жидкость с перешейком. Поэтому
 * анимация здесь обычная UIKit-овская (frame + spring), а морфинг капли
 * делает система: переезд активного элемента между вкладками выглядит как
 * отрыв и слияние капли, а не как подсветка-капсула.
 *
 * Схема:
 *  - по одному прозрачному UIGlassEffect на каждую вкладку (образуют док);
 *  - один более плотный «капля»-элемент с tintColor акцента: он лежит ровно
 *    поверх активной вкладки и переезжает пружиной между слотами;
 *  - всё это живёт в contentView одного UIVisualEffectView с
 *    UIGlassContainerEffect, иначе стекло не может сливаться (нельзя
 *    смешивать стекло со стеклом из разных контейнеров).
 */
final class KlintoGlassContainerView: ExpoView {
  static var isAvailable: Bool {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      // Как и для одиночного стекла, проверяем сами классы: на ранних бетах
      // iOS 26 эффект существовал, но падал при создании.
      return NSClassFromString("UIGlassContainerEffect") != nil && NSClassFromString("UIGlassEffect") != nil
    }
    #endif
    return false
  }

  private var containerEffectView: UIVisualEffectView?
  private var fallbackView: UIVisualEffectView?
  private var tabGlassViews: [UIVisualEffectView] = []
  private var dropletGlassView: UIVisualEffectView?
  private var installed = false
  /** Кадр капли, к которому уже привели анимацию (или поставили без неё). */
  private var dropletFrame: CGRect = .zero
  private var activeIndexValue = -1
  private var itemCountValue = 0

  var itemWidth: CGFloat = 0
  var itemHeight: CGFloat = 0
  var itemGap: CGFloat = 0
  var edgePadding: CGFloat = 0
  var cornerRadius: CGFloat = 0
  var mergeSpacing: CGFloat = 20
  var interactive = true
  var animateTransitions = true
  var glassTint: UIColor?
  var scheme: String?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // Стекло лежит под React-содержимым (иконки, подписи) и касаний не ловит.
    backgroundColor = .clear
    isOpaque = false
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    installIfNeeded()
    layoutGlass()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      teardown()
    } else {
      setNeedsLayout()
    }
  }

  func requestLayout() {
    setNeedsLayout()
  }

  func setItemCount(_ count: Int) {
    let next = max(0, count)
    guard next != itemCountValue else { return }
    itemCountValue = next
    if installed { rebuildGlass() }
  }

  func setActiveIndex(_ index: Int) {
    guard index != activeIndexValue else { return }
    activeIndexValue = index
    guard installed else { return }
    moveDroplet(animated: animateTransitions)
  }

  func applySpacing() {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), let effect = containerEffectView?.effect as? UIGlassContainerEffect {
      effect.spacing = mergeSpacing
    }
    #endif
  }

  func applyScheme() {
    let style: UIUserInterfaceStyle = scheme == "light" ? .light : scheme == "dark" ? .dark : .unspecified
    overrideUserInterfaceStyle = style
    containerEffectView?.overrideUserInterfaceStyle = style
    fallbackView?.overrideUserInterfaceStyle = style
    for glass in tabGlassViews { glass.overrideUserInterfaceStyle = style }
    dropletGlassView?.overrideUserInterfaceStyle = style
  }

  func applyTint() {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      // Тот же тинт у фоновых вкладок: без него clear-стекло почти невидимо.
      for glass in tabGlassViews {
        guard let effect = glass.effect as? UIGlassEffect else { continue }
        effect.tintColor = glassTint
        glass.effect = effect
      }
      if let droplet = dropletGlassView, let effect = droplet.effect as? UIGlassEffect {
        effect.tintColor = glassTint
        effect.isInteractive = interactive
        // Переустанавливаем эффект: UIKit подхватывает изменённые параметры
        // надёжнее через присваивание, чем через мутацию живого объекта.
        droplet.effect = effect
      }
    }
    #endif
  }

  /** Геометрия слота вкладки: ширина из props либо поровну из bounds. */
  private func slotWidth() -> CGFloat {
    let count = max(1, itemCountValue)
    if itemWidth > 0 { return itemWidth }
    return max(0, (bounds.width - edgePadding * 2 - itemGap * CGFloat(count - 1)) / CGFloat(count))
  }

  private func slotFrame(index: Int, width: CGFloat) -> CGRect {
    let height = itemHeight > 0 ? itemHeight : max(0, bounds.height - edgePadding * 2)
    return CGRect(
      x: edgePadding + CGFloat(index) * (width + itemGap),
      y: edgePadding,
      width: width,
      height: height
    )
  }

  private func activeFrame(width: CGFloat? = nil) -> CGRect {
    guard activeIndexValue >= 0, activeIndexValue < tabGlassViews.count else { return .zero }
    return slotFrame(index: activeIndexValue, width: width ?? slotWidth())
  }

  private func installIfNeeded() {
    guard !installed, window != nil, bounds.width > 0, bounds.height > 0 else { return }
    #if compiler(>=6.2)
    if #available(iOS 26.0, *), KlintoGlassContainerView.isAvailable {
      let containerEffect = UIGlassContainerEffect()
      containerEffect.spacing = mergeSpacing
      let container = UIVisualEffectView(effect: containerEffect)
      container.frame = bounds
      container.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      container.isUserInteractionEnabled = false
      container.layer.zPosition = -1
      addSubview(container)
      containerEffectView = container
      installed = true
      applyScheme()
      rebuildGlass()
      return
    }
    #endif
    // Старая iOS или SDK без UIGlassContainerEffect: оставляем докам
    // обычный материал, чтобы поверхность не была пустой.
    let fallback = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
    fallback.frame = bounds
    fallback.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    fallback.isUserInteractionEnabled = false
    fallback.layer.zPosition = -1
    addSubview(fallback)
    fallbackView = fallback
    installed = true
    applyScheme()
  }

  private func rebuildGlass() {
    guard let container = containerEffectView else { return }
    for glass in tabGlassViews { glass.removeFromSuperview() }
    tabGlassViews.removeAll()
    dropletGlassView?.removeFromSuperview()
    dropletGlassView = nil
    dropletFrame = .zero
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      for _ in 0..<itemCountValue {
        let effect = UIGlassEffect(style: .clear)
        effect.isInteractive = false
        effect.tintColor = glassTint
        let glass = UIVisualEffectView(effect: effect)
        glass.isUserInteractionEnabled = false
        container.contentView.addSubview(glass)
        tabGlassViews.append(glass)
      }
      if itemCountValue > 0 {
        let effect = UIGlassEffect(style: .regular)
        effect.isInteractive = interactive
        effect.tintColor = glassTint
        let droplet = UIVisualEffectView(effect: effect)
        droplet.isUserInteractionEnabled = false
        container.contentView.addSubview(droplet)
        dropletGlassView = droplet
      }
      applyScheme()
      applyCorners()
      applySpacing()
    }
    #endif
    setNeedsLayout()
  }

  private func applyCorners() {
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      let tabRadius = max(0, (itemHeight > 0 ? itemHeight : bounds.height - edgePadding * 2) / 2)
      for glass in tabGlassViews {
        glass.cornerConfiguration = .corners(radius: .fixed(Double(tabRadius)))
      }
      dropletGlassView?.cornerConfiguration = .corners(radius: .fixed(Double(tabRadius)))
      containerEffectView?.cornerConfiguration = .corners(radius: .fixed(Double(cornerRadius)))
    }
    #endif
  }

  private func layoutGlass() {
    guard installed else { return }
    containerEffectView?.frame = bounds
    fallbackView?.frame = bounds
    guard containerEffectView != nil else { return }
    applyCorners()
    let width = slotWidth()
    for (index, glass) in tabGlassViews.enumerated() {
      glass.frame = slotFrame(index: index, width: width)
    }
    moveDroplet(animated: false)
  }

  /**
   * Ставит каплю на активный слот. При смене вкладки кадр меняется пружиной:
   * капля стартует поверх старого слота (слита с ним), уезжает и сливается с
   * новым, а контейнер сам рисует перешеек между ними.
   */
  private func moveDroplet(animated: Bool) {
    guard let droplet = dropletGlassView else { return }
    let target = activeFrame()
    guard !target.isEmpty else {
      droplet.frame = .zero
      dropletFrame = .zero
      return
    }
    if animated, !dropletFrame.isEmpty, dropletFrame != target {
      droplet.layer.removeAllAnimations()
      droplet.frame = dropletFrame
      UIView.animate(
        withDuration: 0.5,
        delay: 0,
        usingSpringWithDamping: 0.78,
        initialSpringVelocity: 0.4,
        options: [.allowUserInteraction, .beginFromCurrentState]
      ) {
        droplet.frame = target
      }
      dropletFrame = target
      return
    }
    // Без анимации не дёргаем каплю посреди пружины: layout приходит часто,
    // а цель уже та же, к которой летит анимация.
    if !animated, droplet.layer.animationKeys()?.isEmpty == false, dropletFrame == target {
      return
    }
    droplet.frame = target
    dropletFrame = target
  }

  private func teardown() {
    containerEffectView?.removeFromSuperview()
    containerEffectView = nil
    fallbackView?.removeFromSuperview()
    fallbackView = nil
    for glass in tabGlassViews { glass.removeFromSuperview() }
    tabGlassViews.removeAll()
    dropletGlassView?.removeFromSuperview()
    dropletGlassView = nil
    dropletFrame = .zero
    installed = false
  }
}
