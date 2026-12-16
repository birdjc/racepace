# Refit the heat model (heat_app_analysis.R) and export each marathon result set's temperature/humidity
# effect to docs/data/heat_races.csv. From the repo root:
#   python -I scripts/xlsx-to-csv.py reference/heat-adjusted-pace-main/analysis/K_paper_weather_Database.xlsx heat.csv
#   Rscript scripts/heat-evidence.R heat.csv
# The original script never defines temp_knots; 0/10/20/30 °C reproduces the app's table (checked below).
suppressMessages({library(mgcv); library(jsonlite)})
d <- read.csv(commandArgs(TRUE)[1], check.names = FALSE, fileEncoding = "UTF-8", colClasses = "character")
d <- d[, names(d) != "xxx"]; d <- d[d$race_type == "Marathon", ]
mins <- function(x) sapply(strsplit(x, ":"), function(q) if (length(q) != 3) NA else sum(as.numeric(q) * c(60, 1, 1/60)))
l <- do.call(rbind, lapply(grep("^time_[0-9]+$", names(d), value = TRUE), function(k) data.frame(
  id = seq_len(nrow(d)), event = paste(d$competition, tolower(d$host_nation), sep = "_"), sex = d$sex,
  year = as.numeric(d$year), t = as.numeric(d$air_temp_c), rh = as.numeric(d$humidity_pct),
  log_place = log(as.numeric(sub("time_", "", k))), min = mins(d[[k]]))))
l <- l[!is.na(l$min) & l$min > 0, ]
l <- l[complete.cases(l), ]
l$log_speed <- log(42195 / (l$min * 60)); l$event <- factor(l$event); l$sex <- factor(l$sex)
m <- bam(log_speed ~ 1 + sex + s(log_place, k = 6, bs = "tp") + s(event, bs = "re") + s(year, bs = "tp", k = 12) +
           te(t, rh, bs = c("cr", "cr"), k = c(4, 5)),
         knots = list(t = c(0, 10, 20, 30), rh = c(0, 20, 40, 60, 80)), data = l, method = "fREML")
te <- function(x) predict(m, x, type = "terms", terms = "te(t,rh)")[, 1]
ref <- l[1, ]; ref$t <- 8; ref$rh <- 0

g <- as.data.frame(fromJSON("formulas/data/heat_humidity_adjustments_fine_v2025-09-04.json"))
names(g) <- c("t", "rh", "adj")
nd <- l[rep(1, nrow(g)), ]; nd$t <- g$t; nd$rh <- g$rh
a <- pmin(te(nd) - te(ref), 0)
for (tt in unique(g$t)) { i <- which(g$t == tt); i <- i[order(g$rh[i])]; a[i] <- cummin(a[i]) }
cat("largest difference from the app's table (log speed):", max(abs(a - g$adj)), "\n")

l$eff <- residuals(m) + te(l) - te(ref)
o <- aggregate(cbind(eff, t, rh) ~ id, l, mean)
o$n <- as.vector(table(l$id)[as.character(o$id)])
o <- data.frame(temp_c = round(o$t, 1), rh_pct = round(o$rh, 1), n_times = o$n, speed_change_pct = round((exp(o$eff) - 1) * 100, 2))
write.csv(o[order(o$temp_c, o$rh_pct), ], "docs/data/heat_races.csv", row.names = FALSE, quote = FALSE)
