| Workers | Pages | Duration (s) | Throughput (pages/min) | Speedup vs 1 Worker | Scaling Efficiency |
| :-----: | :---: | :----------: | :--------------------: | :-----------------: | :----------------: |
|    1    |  580  |     7.57     |         4595.9         |         1x          |        100%        |
|    2    |  580  |     7.54     |         4612.3         |         1x          |        50%         |
|    4    |  580  |     7.56     |         4601.3         |         1x          |        25%         |

```mermaid
xychart-beta
    title "Horizontal Scaling Throughput (550 Pages)"
    x-axis ["1w", "2w", "4w"]
    y-axis "Pages per Minute" 0 --> 5350
    bar [4596, 4612, 4601]
    line [4596, 4612, 4601]
```
