| Workers | Pages | Duration (s) | Throughput (pages/min) | Speedup vs 1 Worker | Scaling Efficiency |
| :-----: | :---: | :----------: | :--------------------: | :-----------------: | :----------------: |
|    1    |  580  |    15.47     |          2250          |         1x          |        100%        |
|    2    |  580  |     9.24     |         3765.8         |        1.67x        |       83.5%        |
|    4    |  580  |     6.47     |         5376.2         |        2.39x        |       59.8%        |

```mermaid
xychart-beta
    title "Horizontal Scaling Throughput (550 Pages)"
    x-axis ["1w", "2w", "4w"]
    y-axis "Pages per Minute" 0 --> 6200
    bar [2250, 3766, 5376]
    line [2250, 3766, 5376]
```
